import {poolFromQuota} from './cockpit.mjs';

export function parsePoolGroups(labels) {
  const groups=[];
  if (!Array.isArray(labels)) return groups;
  for (let i=0;i+5<labels.length;i++) {
    const [plan,count,h,x,w,y]=labels.slice(i,i+6);
    if (!/^[a-z]{2,20}$/i.test(plan) || !/^\d+$/.test(count) || h!=='5h' || w!=='周') continue;
    if (![x,y].every(value=>/^\d+(\.\d+)?%$/.test(value))) continue;
    groups.push({plan:plan.toUpperCase(),count:+count,hourly:parseFloat(x),weekly:parseFloat(y)});
    i+=5;
  }
  return groups;
}

export function preparePool(accounts,members,native,boundId,latestId,now=Date.now()) {
  const active=boundId==='__api_service__';
  const known=Array.isArray(members);
  const ordered=accounts.map(a=>({...a,isCurrent:!active && a.id===boundId}));
  const index=new Map(ordered.map(a=>[a.id,a]));
  const byPlan=new Map();
  let available=0,paused=0,exhausted=0,missing=0;
  const found=new Set();
  for (const entry of known?members:[]) {
    const id=entry?.sourceAccountId||entry?.accountId;
    const row=index.get(id)||index.get(entry?.accountId);
    if (!id || found.has(row?.id||id)) continue;
    found.add(row?.id||id);
    if (!row) {
      missing++;
      if (active) ordered.push({email:'未识别的绑定账号 '+missing,name:'',alias:ordered.length+1,
        subscriptionTier:'Codex',points:[],member:{reason:'账号缺失',tone:'warn'}});
      continue;
    }
    const pool=poolFromQuota(row.quota,now);
    const plan=row.subscriptionTier.toUpperCase();
    if (!byPlan.has(plan)) byPlan.set(plan,{plan,count:0,hourly:0,weekly:0,hourlyKnown:0,weeklyKnown:0});
    const bucket=byPlan.get(plan);
    bucket.count++;
    let reason='额度可用',tone='good';
    if (entry.paused) { reason='已暂停';tone='muted';paused++; }
    else if (!pool.has5h && !pool.hasWeekly) {reason='等待刷新';tone='muted';}
    else if (pool.remainingPct===0 || pool.weeklyRemainingPct===0) {
      exhausted++;
      reason=pool.weeklyRemainingPct===0?'周额度已用尽':'5h 已用尽';
      tone='warn';
    } else if (pool.has5h && pool.hasWeekly) available++;
    else {reason='部分额度未知';tone='muted';}
    row.member={reason,tone,paused:Boolean(entry.paused),recent:active && row.id===latestId};
    if (!entry.paused) {
      for (const [key,value] of [['hourly',pool.remainingPct],['weekly',pool.weeklyRemainingPct]]) {
        if (!Number.isFinite(value)) continue;
        bucket[key]+=value;
        bucket[key+'Known']++;
      }
    }
  }
  const count=found.size;
  const health=count && native?.health?.total===count?native.health:null;
  const uiGroups=parsePoolGroups(native?.labels);
  const official=known && uiGroups.length>0 && uiGroups.reduce((s,g)=>s+g.count,0)===count &&
    uiGroups.every(g=>byPlan.get(g.plan)?.count===g.count);
  const groups=official?uiGroups:[...byPlan.values()].map(b=>({
    plan:b.plan,count:b.count,
    hourly:b.hourlyKnown?+b.hourly.toFixed(1):null,weekly:b.weeklyKnown?+b.weekly.toFixed(1):null,
    incomplete:b.hourlyKnown!==b.count || b.weeklyKnown!==b.count
  }));
  const pool={active,known,count,available,paused,exhausted,missing,groups,health,official};
  ordered.sort((a,b)=>Number(b.isCurrent)-Number(a.isCurrent) || Number(Boolean(b.member?.recent))-Number(Boolean(a.member?.recent)));
  return {ordered,pool};
}
