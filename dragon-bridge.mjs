// One bounded, identity-free handoff from the existing local monitor to the pet.
// No account handles, conversation content, configuration or credentials are written.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {preparePool} from './pool.mjs';

export const displayFile=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),
  'CodexStatusLite','quota-display.v1.json');

const sum=(groups,key)=>groups.length && groups.every(g=>Number.isFinite(g[key])) ?
  +groups.reduce((n,g)=>n+g[key],0).toFixed(2):null;

export function displaySnapshot(source,now=Date.now()) {
  const mode=source.boundId==='__api_service__'?'api':
    source.boundId && source.accounts.some(a=>a.id===source.boundId)?'direct':'unknown';
  const base={schema:1,mode,at:now,stale:Boolean(source.stale),lastSuccess:source.lastSuccess||0};
  if (mode==='direct' && source.switches?.directSince) {
    // The latest rollout may still belong to the previous account. Share just
    // the selected balance until the pet sees a newer official record.
    const q=source.accounts.find(a=>a.id===source.boundId)?.quota;
    const window=key=>{
      const w=q?.status==='available'?q.data?.[key]:null;
      if (!w || (w.resetAt && w.resetAt<=now) || !Number.isFinite(w.remainingPercent)) return null;
      return {remaining:w.remainingPercent,nextResetAt:w.resetAt||0};
    };
    return {...base,switchedAt:source.switches.directSince,measuredAt:q?.updatedAt||0,
      hourly:window('hourly'),weekly:window('weekly')};
  }
  if (mode!=='api') return base;
  const {pool,ordered}=preparePool(source.accounts,source.members,source.native,source.boundId,null,now);
  const members=ordered.filter(a=>a.member && !a.member.paused && a.quota?.status==='available');
  const next=key=>{
    const values=members.map(a=>a.quota.data[key]?.resetAt).filter(x=>Number.isFinite(x)&&x>now);
    return values.length?Math.min(...values):0;
  };
  const complete=pool.known && pool.count>0 && pool.missing===0;
  const value=key=>complete?sum(pool.groups,key):null;
  return {...base,source:pool.official?'cockpit-window':'cockpit-cache',count:pool.count,
    available:pool.health?.available??pool.available,
    hourly:{remaining:value('hourly'),nextResetAt:next('hourly')},
    weekly:{remaining:value('weekly'),nextResetAt:next('weekly')}};
}

export class DisplayPublisher {
  constructor(file=displayFile) { this.file=file;this.signature='';this.lastWrite=0; }
  publish(source,now=Date.now()) {
    if (!source.updated) return false;
    const data=displaySnapshot(source,now);
    const signature=JSON.stringify({...data,at:0});
    if (signature===this.signature && now-this.lastWrite<15000) return false;
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    const scratch=this.file+'.'+process.pid+'.tmp';
    try {
      fs.writeFileSync(scratch,JSON.stringify(data)+'\n',{mode:0o600});
      fs.renameSync(scratch,this.file);
    } finally {try{fs.unlinkSync(scratch);}catch{}}
    this.signature=signature;this.lastWrite=now;
    return true;
  }
}
