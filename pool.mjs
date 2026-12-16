import {poolFromQuota} from './cockpit.mjs';

// Shared by the data model and the isolated renderer. A true zero is the
// only exhausted state, even if a positive fraction would display as 0%.
export function quotaTone(remaining,capacity=100) {
  if (!Number.isFinite(remaining) || !Number.isFinite(capacity) ||
      capacity<=0 || remaining<0 || remaining>capacity) return 'muted';
  if (remaining===0) return 'empty';
  return remaining<=capacity*0.30?'low':'good';
}

export function parsePoolGroups(labels) {
  const groups=new Map();
  if (!Array.isArray(labels)) return [];
  for (let i=0;i+5<labels.length;i++) {
    const [plan,count,h,x,w,y]=labels.slice(i,i+6);
    if (!/^[a-z]{2,20}$/i.test(plan) || !/^\d+$/.test(count) || h!=='5h' || w!=='周') continue;
    if (![x,y].every(value=>/^\d+(\.\d+)?%$/.test(value))) continue;
    const key=plan.toUpperCase().replace(/^CHATGPT(PLUS|PRO|TEAM|BUSINESS|ENTERPRISE|GO|FREE)PLAN$/,'$1');
    const bucket=groups.get(key)||{plan:key,count:0,hourly:0,weekly:0};
    bucket.count+=Number(count);
    bucket.hourly=+(bucket.hourly+parseFloat(x)).toFixed(2);
    bucket.weekly=+(bucket.weekly+parseFloat(y)).toFixed(2);
    groups.set(key,bucket);
    i+=5;
  }
  return [...groups.values()];
}

// A member becomes usable only after every depleted window has reset.
// Ignore reset clocks on windows which still have balance, and never
// interpret a missing clock as "ready now".
function recoveryTime(pool) {
  const resets=[];
  if (pool.remainingPct===0) resets.push(Date.parse(pool.resetTime));
  if (pool.weeklyRemainingPct===0) resets.push(Date.parse(pool.weeklyResetTime));
  return resets.length && resets.every(Number.isFinite)?Math.max(...resets):null;
}

function memberOrder(row) {
  if (!row.member) return 5;
  if (row.member.paused || !row.id) return 4;
  if (row.member.usable) return 0;
  if (row.member.recoveryAt) return 1;
  return 2;
}

function comparePoolRows(a,b) {
  const group=memberOrder(a)-memberOrder(b);
  if (group) return group;
  const time=(a.member?.recoveryAt||0)-(b.member?.recoveryAt||0);
  if (time) return time;
  // Recent is a tie-breaker, never a reason to move a depleted account
  // above a usable account or one recovering sooner. Other ties stay stable.
  return Number(Boolean(b.member?.recent))-Number(Boolean(a.member?.recent));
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
        subscriptionTier:'Codex',points:[],member:{reason:'账号缺失',tone:'muted'}});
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
      reason=pool.weeklyRemainingPct===0?(pool.remainingPct===0?'5h、周额度已用尽':'周额度已用尽'):'5h 已用尽';
      tone='empty';
    } else if (pool.has5h && pool.hasWeekly) {
      available++;
      const low5h=quotaTone(pool.remainingPct)==='low';
      const lowWeek=quotaTone(pool.weeklyRemainingPct)==='low';
      if (low5h || lowWeek) {
        tone='low';
        reason=low5h && lowWeek?'5h、周额度偏低':low5h?'5h 额度偏低':'周额度偏低';
      }
    } else {reason='部分额度未知';tone='muted';}
    row.member={reason,tone,paused:Boolean(entry.paused),recent:active && row.id===latestId,
      usable:!entry.paused && pool.remainingPct>0 && pool.weeklyRemainingPct>0,
      recoveryAt:entry.paused?null:recoveryTime(pool)};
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
  if (active) ordered.sort(comparePoolRows);
  else ordered.sort((a,b)=>Number(b.isCurrent)-Number(a.isCurrent));
  return {ordered,pool};
}
