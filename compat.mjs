// Normalize known display-only variations. Reject unknown shapes instead of
// replacing the last working pool with an apparently valid empty list.
const list=(value,keys)=>{
  if (Array.isArray(value)) return value;
  for (const key of keys) if (Array.isArray(value?.[key])) return value[key];
  if (value?.data && value.data!==value) return list(value.data,keys);
  throw new Error('unsupported-list');
};
const validId=id=>typeof id==='string' && id.length>0 && id.length<256 && !id.startsWith('-');
export function accountList(raw) {
  const seen=new Set();
  const rows=list(raw,['accounts','items']);
  return rows.flatMap(a=>{
    const id=a?.id??a?.accountId??a?.account_id;
    if (!validId(id)) throw new Error('unsupported-account');
    if (seen.has(id)) return [];
    seen.add(id);
    return [{id,email:a.email,name:a.name,plan:a.plan??a.planType??a.plan_type}];
  });
}
export function binding(raw) {
  const data=raw?.data??raw;
  if (!data || typeof data!=='object') throw new Error('unsupported-binding');
  if (!Object.hasOwn(data,'boundAccountId') && !Object.hasOwn(data,'bound_account_id')) throw new Error('unsupported-binding');
  const id=data.boundAccountId??data.bound_account_id??null;
  if (id!==null && !validId(id)) throw new Error('invalid-binding');
  return {boundAccountId:id};
}
export function memberList(raw) {
  return list(raw,['members','items','accounts']).map(a=>{
    const accountId=a?.accountId??a?.account_id??a?.id;
    const sourceAccountId=a?.sourceAccountId??a?.source_account_id??accountId;
    if (!validId(accountId)||!validId(sourceAccountId)) throw new Error('unsupported-member');
    const paused=a.paused??a.isPaused??a.is_paused??(typeof a.enabled==='boolean'?!a.enabled:undefined);
    if (typeof paused!=='boolean') throw new Error('unknown-member-state');
    return {sourceAccountId,accountId,paused};
  });
}
export function millis(value) {
  if (typeof value==='string' && /^\d{4}-\d\d-\d\dT/.test(value)) value=Date.parse(value);
  else if (typeof value==='string' && /^\d+$/.test(value)) value=Number(value);
  if (!Number.isFinite(value)||value<=0 || value>=8.64e15) return 0;
  return Math.round(value<1e12?value*1000:value);
}
function percent(v) {
  if (typeof v==='string' && /^\d+(\.\d+)?%?$/.test(v)) v=parseFloat(v);
  return Number.isFinite(v)&&v>=0&&v<=100?v:null;
}
export function normalizeQuota(result,expected) {
  const root=result?.data?.quota?result.data:result;
  const owner=root?.accountId??root?.account_id;
  if (owner && owner!==expected) throw new Error('account-mismatch');
  const q=root?.quota??root;
  const data=q?.data??q;
  const status=String(q?.status??data?.status??'').toLowerCase();
  if (!status) throw new Error('missing-quota-status');
  const normalized={status,updatedAt:millis(q.updatedAt??q.updated_at??data.updatedAt??data.updated_at),data:{}};
  if (status!=='available') return normalized;
  for (const [name,alt] of [['hourly','primary'],['weekly','secondary']]) {
    const w=data?.[name]??data?.[alt];
    if (!w) continue;
    const minutes=w.windowMinutes??w.window_minutes;
    if (minutes!=null && Number(minutes)!==(name==='hourly'?300:10080)) continue;
    const used=percent(w.usedPercent??w.used_percent);
    const remaining=percent(w.remainingPercent??w.remaining_percent??w.remaining);
    if (remaining==null && used==null) continue;
    const reset=w.resetAt??w.reset_at??w.resetsAt??w.resets_at;
    const resetAt=millis(reset);
    if (reset && !resetAt) continue;
    normalized.data[name]={remainingPercent:remaining??+(100-used).toFixed(2),resetAt};
  }
  if (!Object.keys(normalized.data).length) throw new Error('unsupported-quota');
  return normalized;
}

// A failed request is not evidence that a binding was removed. Never retain cached
// data indefinitely, never persist it to disk, and never override an explicit empty list.
export const CACHE_TTL=5*60000;
export class LastKnown {
  constructor(ttl=CACHE_TTL) {
    this.ttl=ttl;
    this.entries=new Map();
  }
  read(key,data,now) {
    if (data!==undefined) {
      this.entries.set(key,{data,at:now});
      return {data,stale:false,at:now};
    }
    const previous=this.entries.get(key);
    if (previous && now>=previous.at && now-previous.at<this.ttl) return {...previous,stale:true};
    this.entries.delete(key);
    return {data:undefined,stale:true,at:0};
  }
  prune(ids,now) {
    for (const [key,entry] of this.entries)
      if ((key.startsWith('quota:')&&!ids.has(key.slice(6))) || now-entry.at>=this.ttl) this.entries.delete(key);
  }
}
