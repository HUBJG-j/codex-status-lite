import {millis,normalizeQuota} from './compat.mjs';

const API='__api_service__';
const FRESH_MS=30000;
const EVENT_TTL=120000;
const SAME_ACCOUNT_MS=60000;
const FAILURE_BACKOFF=300000;

function isFresh(quota,now) {
  if (quota?.status!=='available' || !(quota.updatedAt>0) ||
      quota.updatedAt>now+5000 || now-quota.updatedAt>FRESH_MS) return false;
  const windows=Object.values(quota.data||{});
  return windows.length>0 && windows.every(w=>!w.resetAt || w.resetAt>now);
}

function enabledMember(members,id) {
  return members?.find(m=>!m.paused && (m.accountId===id || m.sourceAccountId===id));
}

// This coordinator belongs to the one installed daemon. Opening a panel or
// inspecting an older conversation is not evidence of a binding change.
export class SwitchRefresh {
  constructor({now=Date.now}={}) {
    this.now=now;
    this.previous=null;
    this.directSince=0;
    this.sessions=new Map();
    this.attempted=new Map();
    this.quietUntil=0;
    this.enteredApi=0;
    this.observedAt=0;
    this.events=0;
    this.requests=0;
    this.last=null;
    this.nextProbe=0;
  }
  note(kind,state) {
    this.last={kind,state,at:this.now()};
  }
  get report() {
    return {events:this.events,requests:this.requests,last:this.last};
  }
  // Only successful, newer calls in the same session indicate a routing
  // change. Concurrent independent chats may legitimately use different accounts.
  transitions(bound,service) {
    const now=this.now();
    const first=this.previous===null;
    const changed=!first && this.previous!==bound;
    this.previous=bound;
    const targets=new Map();
    if (changed) {
      this.enteredApi=bound===API?Math.max(this.observedAt+1,now-EVENT_TTL):0;
      this.directSince=bound===API?0:now;
    }
    this.observedAt=now;
    if (bound!==API) {
      this.sessions.clear();
      if (changed) targets.set(bound,'direct');
      return targets;
    }
    const latest=new Map();
    for (const row of service||[]) {
      const ts=millis(row.ts);
      if (!row.id || !row.account || !ts || ts>now+5000) continue;
      if ((latest.get(row.id)?.ts||0)<ts) latest.set(row.id,{ts,account:row.account});
    }
    let firstRoute=null;
    for (const [session,entry] of latest) {
      const prior=this.sessions.get(session);
      if (prior && entry.ts<=prior.ts) continue;
      this.sessions.set(session,entry);
      if (first || now-entry.ts>EVENT_TTL) continue;
      if (this.enteredApi && entry.ts>=this.enteredApi && (!firstRoute || entry.ts>firstRoute.ts)) firstRoute=entry;
      if (prior && prior.account!==entry.account && !changed) targets.set(entry.account,'api');
    }
    if (firstRoute) {
      targets.set(firstRoute.account,'api');
      this.enteredApi=0;
    }
    for (const [session,item] of this.sessions) {
      if (now-item.ts>86400000 && !latest.has(session)) this.sessions.delete(session);
    }
    return targets;
  }
  async sync(cli,rows,members,bound,service) {
    if (!bound || !Array.isArray(rows)) return false;
    const targets=this.transitions(bound,service);
    let updated=false;
    const seen=new Set();
    for (const [id,kind] of targets) {
      const member=kind==='api'?enabledMember(members,id):null;
      if (kind==='api' && !member) continue;
      const row=rows.find(a=>a.id===(member?.sourceAccountId||id))||rows.find(a=>a.id===id);
      if (!row || row.id===API || seen.has(row.id)) continue;
      seen.add(row.id);
      this.events++;
      const now=this.now();
      if (isFresh(row.quota,now)) {
        this.note(kind,'fresh-cache');
        continue;
      }
      if (now<this.quietUntil || now<(this.attempted.get(row.id)||0)) {
        this.note(kind,'coalesced');
        continue;
      }
      // If the user switches twice in quick succession, don't refresh an
      // intermediate target. No credentials, permissions or routes are changed.
      try {
        const check=await cli.status();
        if (check?.boundAccountId!==bound) {this.note(kind,'superseded');continue;}
        if (kind==='api') {
          const confirmed=enabledMember(await cli.members(),id);
          if (!confirmed || ![confirmed.sourceAccountId,confirmed.accountId].includes(row.id)) {
            this.note(kind,'superseded');
            continue;
          }
        }
        // Cockpit itself may already have updated this one account on switch.
        const cached=await cli.quota(row.id).catch(()=>null);
        if (cached) {
          const recent=normalizeQuota(cached,row.id);
          if (isFresh(recent,this.now())) {
            row.quota=recent;
            updated=true;
            this.note(kind,'fresh-cache');
            continue;
          }
        }
        this.attempted.set(row.id,this.now()+SAME_ACCOUNT_MS);
        this.requests++;
        this.note(kind,'refreshing');
        const raw=await cli.refreshQuota(row.id);
        const result=normalizeQuota(raw,row.id);
        if (!isFresh(result,this.now()) || (row.quota?.updatedAt||0)>result.updatedAt)
          throw new Error('not-refreshed');
        row.quota=result;
        updated=true;
        this.note(kind,'refreshed');
      } catch {
        this.quietUntil=this.now()+FAILURE_BACKOFF;
        this.note(kind,'failed');
      }
    }
    for (const [key,until] of this.attempted) if (until<=this.now()) this.attempted.delete(key);
    return updated;
  }
}
