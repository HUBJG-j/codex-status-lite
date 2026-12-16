import {millis,normalizeQuota} from './compat.mjs';

const API='__api_service__';
const FRESH_MS=30000;
const EVENT_TTL=120000;
const SAME_ACCOUNT_MS=60000;
const FAILURE_BACKOFF=300000;

function isFresh(quota,now,usedAt=0) {
  if (quota?.status!=='available' || !(quota.updatedAt>0) ||
      quota.updatedAt>now+5000 || now-quota.updatedAt>FRESH_MS ||
      quota.updatedAt<Math.floor(usedAt/1000)*1000) return false;
  const windows=Object.values(quota.data||{});
  return windows.length>0 && windows.every(w=>!w.resetAt || w.resetAt>now);
}

function enabledMember(members,id) {
  return members?.find(m=>!m.paused && (m.accountId===id || m.sourceAccountId===id));
}

// The installed daemon is the only caller. Keep identities in memory, and
// publish counts only. A panel visit or a different chat is not a switch.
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
  get report() {
    return {events:this.events,requests:this.requests,last:this.last};
  }
  transitions(bound,service) {
    const now=this.now(),previous=this.previous;
    const first=previous===null,changed=!first && previous!==bound;
    this.previous=bound;
    const changes=[];
    const direct=id=>({id,kind:'direct'});
    const api=entry=>({id:entry.account,kind:'api',usedAt:entry.ts});
    if (changed) {
      this.enteredApi=bound===API?Math.max(this.observedAt+1,now-EVENT_TTL):0;
      this.directSince=bound===API?0:now;
    }
    this.observedAt=now;
    if (bound!==API) {
      if (changed) {
        let outgoing;
        if (previous!==API) outgoing=direct(previous);
        else {
          // A mode change has no single outgoing API owner if several
          // conversations were using different accounts. Never guess.
          const recent=[...this.sessions.values()].filter(r=>now-r.ts<=EVENT_TTL);
          if (new Set(recent.map(r=>r.account)).size===1)
            outgoing=api(recent.reduce((a,b)=>a.ts>b.ts?a:b));
        }
        changes.push({incoming:direct(bound),outgoing});
      }
      this.sessions.clear();
      return changes;
    }

    const latest=new Map(),delta=[];
    for (const row of service||[]) {
      const ts=millis(row.ts);
      if (!row.id || !row.account || !ts || ts>now+5000) continue;
      const prior=this.sessions.get(row.id);
      const entry={ts,account:row.account};
      if ((latest.get(row.id)?.ts||0)<ts) latest.set(row.id,entry);
      if (prior && ts>prior.ts && !first && !changed) delta.push({session:row.id,entry});
    }
    // A -> B -> C can complete in one poll. Preserve the intermediate
    // account as a departed member, while deduplicating it across both roles.
    for (const {session,entry} of delta.sort((a,b)=>a.entry.ts-b.entry.ts)) {
      const prior=this.sessions.get(session);
      if (entry.ts<=prior.ts) continue;
      this.sessions.set(session,entry);
      if (now-entry.ts<=EVENT_TTL && prior.account!==entry.account)
        changes.push({incoming:api(entry),outgoing:api(prior)});
    }
    let firstRoute=null;
    for (const [session,entry] of latest) {
      if (entry.ts>(this.sessions.get(session)?.ts||0)) this.sessions.set(session,entry);
      if (!first && now-entry.ts<=EVENT_TTL && this.enteredApi && entry.ts>=this.enteredApi &&
          (!firstRoute || entry.ts<firstRoute.ts)) firstRoute=entry;
    }
    // Leaving a real direct account is an event in its own right. Wait for
    // an observed successful request before identifying the incoming API member.
    if (changed || firstRoute) changes.push({
      incoming:firstRoute?api(firstRoute):undefined,
      outgoing:changed?direct(previous):undefined
    });
    if (firstRoute) this.enteredApi=0;
    for (const [session,item] of this.sessions)
      if (now-item.ts>86400000 && !latest.has(session)) this.sessions.delete(session);
    return changes;
  }
  async refreshOne(cli,target,bound) {
    const {row,kind,id,usedAt}=target,now=this.now();
    if (isFresh(row.quota,now,usedAt)) return 'fresh-cache';
    if (now<this.quietUntil || now<(this.attempted.get(row.id)||0)) return 'coalesced';
    try {
      if ((await cli.status())?.boundAccountId!==bound) return 'superseded';
      if (kind==='api') {
        const member=enabledMember(await cli.members(),id);
        if (!member || ![member.sourceAccountId,member.accountId].includes(row.id)) return 'superseded';
      }
      const cached=await cli.quota(row.id).catch(()=>null);
      if (cached) {
        const recent=normalizeQuota(cached,row.id);
        if (isFresh(recent,this.now(),usedAt) && (row.quota?.updatedAt||0)<=recent.updatedAt) {
          row.quota=recent;
          return 'fresh-cache';
        }
      }
      this.attempted.set(row.id,this.now()+SAME_ACCOUNT_MS);
      this.requests++;
      const result=normalizeQuota(await cli.refreshQuota(row.id),row.id);
      if (!isFresh(result,this.now(),usedAt) || (row.quota?.updatedAt||0)>result.updatedAt)
        throw new Error('not-refreshed');
      row.quota=result;
      return 'refreshed';
    } catch {
      this.quietUntil=this.now()+FAILURE_BACKOFF;
      return 'failed';
    }
  }
  async sync(cli,rows,members,bound,service) {
    if (!bound || !Array.isArray(rows)) return false;
    const changes=this.transitions(bound,service);
    if (!changes.length) return false;
    const resolve=endpoint=>{
      if (!endpoint || endpoint.id===API) return null;
      const {id,kind}=endpoint;
      const member=kind==='api'?enabledMember(members,id):null;
      if (kind==='api' && !member) return null;
      const row=rows.find(a=>a.id===(member?.sourceAccountId||id))||rows.find(a=>a.id===id);
      return row && row.id!==API?{...endpoint,row}:null;
    };
    const accepted=[];
    for (const change of changes) {
      const incoming=resolve(change.incoming),outgoing=resolve(change.outgoing);
      // An unknown or paused next API route cannot establish a member handoff.
      if (change.incoming && !incoming && change.outgoing?.kind!=='direct') continue;
      if (change.incoming?.kind==='direct' && !incoming) continue;
      if (incoming || outgoing) accepted.push({incoming,outgoing});
    }
    if (!accepted.length) return false;
    this.events+=accepted.length;
    const targets=new Map();
    // Prefer incoming accounts, then check the outgoing accounts. Multiple
    // sessions or aliases referring to the same saved account share one query.
    for (const side of ['incoming','outgoing']) {
      for (const change of accepted) {
        const item=change[side];
        if (!item) continue;
        const id=item.row.id;
        if (!targets.has(id)) targets.set(id,{...item,usedAt:0,incoming:false,outgoing:false});
        const target=targets.get(id);
        target[side]=true;
        // A pre-consumption cache is not proof of the outgoing final balance.
        if (side==='outgoing') target.usedAt=Math.max(target.usedAt,item.usedAt||0);
      }
    }
    const counts={incoming:0,outgoing:0,targets:targets.size,refreshed:0,cached:0,skipped:0,failed:0};
    for (const t of targets.values()) {
      if (t.incoming) counts.incoming++;
      if (t.outgoing) counts.outgoing++;
    }
    const mark=state=>{this.last={kind:bound===API?'api':'direct',state,at:this.now(),...counts};};
    mark('refreshing');
    let updated=false,superseded=false;
    for (const target of targets.values()) {
      const old=target.row.quota;
      const result=await this.refreshOne(cli,target,bound);
      if (old!==target.row.quota) updated=true;
      if (result==='refreshed') counts.refreshed++;
      else if (result==='fresh-cache') counts.cached++;
      else if (result==='failed') counts.failed++;
      else {counts.skipped++;if (result==='superseded') superseded=true;}
    }
    mark(counts.failed?'failed':superseded?'superseded':counts.skipped?'coalesced':
      counts.refreshed?'refreshed':'fresh-cache');
    for (const [key,until] of this.attempted) if (until<=this.now()) this.attempted.delete(key);
    return updated;
  }
}
