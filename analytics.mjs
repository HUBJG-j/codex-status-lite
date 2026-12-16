import path from 'node:path';

const HOUR=3600000, DAY=24*HOUR;
const n=x=>Number.isSafeInteger(x) && x>0?x:0;
const pct=(num,den)=>den>0?+(100*num/den).toFixed(1):0;
const rank=(a,b)=>b.totalTokens-a.totalTokens;
const pad=x=>String(x).padStart(2,'0');

export function normalizeUsage(rows) {
  const result=[];
  for (const r of rows) {
    if (typeof r.id !== 'string' || !r.id || r.ts<1 || !Number.isFinite(r.ts)) continue;
    const prompt=n(r.input),cached=Math.min(n(r.cached),prompt),out=n(r.output);
    const timing={};
    if (r.account) timing.account=r.account;
    if (Number.isFinite(r.cost) && r.cost>=0) timing.cost=r.cost;
    if (r.first>0 && r.first<=r.latency) timing.ttft=r.first/1000;
    if (r.latency>0) {
      timing.duration=r.latency/1000;
      timing.tps=out/timing.duration;
    }
    if (r.generation>0) {
      timing.stream=r.generation/1000;
      timing.streamTps=out/timing.stream;
    }
    result.push({...timing,id:r.id,model:String(r.model||'Codex').slice(0,120),at:r.ts<1e12?r.ts*1000:r.ts,
      project:r.project?path.win32.basename(r.project):'未分组',input:prompt-cached,cached,out,total:prompt+out});
  }
  return result.sort((a,b)=>a.at-b.at);
}

export function rangeFor(key,now,pool,first,start,end) {
  const today=new Date(now);
  today.setHours(0,0,0,0);
  let from=today.getTime(),to=now,label='今日';
  if (key==='cycle' || key==='week') {
    const reset=Date.parse(pool?.weeklyResetTime);
    const anchored=reset>now && reset<=now+7*DAY;
    from=anchored?reset-7*DAY:from-((today.getDay()+6)%7)*DAY;
    label=anchored?'当前周期':'本周';
  } else if (key==='5h' || key==='24h') {
    const hours=parseInt(key);
    from=now-hours*HOUR;
    label='近 '+hours+' 小时';
  } else if (['7d','14d','30d'].includes(key)) {
    today.setDate(today.getDate()-parseInt(key)+1);
    from=today.getTime();
    label='近 '+parseInt(key)+' 天';
  } else if (key==='custom') {
    const a=Number(start),b=Number(end);
    if (a>0 && b>0 && Math.max(a,b)<8.64e15) {
      from=Math.min(a,b);
      to=Math.max(a,b);
    }
    label='自定义时段';
  } else if (key==='all') {
    from=first||from;
    label='全部';
  } else key='today';
  return {key,startMs:from,endMs:to,label};
}

function bucket() {
  return {calls:0,inputTokens:0,cacheReadTokens:0,outputTokens:0,thinkingTokens:0,totalTokens:0,
    costUsd:0,unpricedCalls:0,speedSum:0,speedSampleCount:0,sessions:new Set(),models:new Map()};
}
function modelFields(model) {
  return {modelKey:model,modelShort:model,modelLabel:model,modelUpstream:model,upstreamModel:model,rawModel:model};
}
function add(b,r,byModel=true) {
  b.calls++;
  if (Number.isFinite(r.cost)) b.costUsd+=r.cost;
  else b.unpricedCalls++;
  if (r.tps>0) { b.speedSum+=r.tps; b.speedSampleCount++; }
  b.sessions.add(r.id);
  b.inputTokens+=r.input;
  b.cacheReadTokens+=r.cached;
  b.outputTokens+=r.out;
  b.thinkingTokens+=r.thinking||0;
  b.totalTokens+=r.total;
  b.lastTimestampMs=r.at;
  b.latestCascadeId=r.id;
  if (byModel) {
    if (!b.models.has(r.model)) b.models.set(r.model,{...bucket(),...modelFields(r.model)});
    add(b.models.get(r.model),r,false);
  }
}
function finish(b) {
  const {sessions,models,speedSum,...rest}=b;
  return {...rest,sessionCount:sessions.size,conversationsCount:sessions.size,
    avgTokPerSec:b.speedSampleCount?speedSum/b.speedSampleCount:null,
    responseTokens:b.outputTokens-b.thinkingTokens,
    cacheHitPct:pct(b.cacheReadTokens,b.inputTokens+b.cacheReadTokens),
    models:[...models.values()].map(m=>({...finish(m),sharePct:pct(m.totalTokens,b.totalTokens)})).sort(rank)};
}

function trend(range,rows) {
  const span=range.endMs-range.startMs;
  const unit=span<=6*HOUR?15*60000:span<=2*DAY?HOUR:DAY*Math.max(1,Math.ceil(span/(366*DAY)));
  const firstDay=new Date(range.startMs);
  firstDay.setHours(0,0,0,0);
  const start=unit>=DAY?+firstDay:Math.floor(range.startMs/unit)*unit;
  const bins=[];
  for (let t=start;t<=range.endMs && bins.length<400;t+=unit) {
    const d=new Date(t),date=(d.getMonth()+1)+'/'+pad(d.getDate());
    const clock=pad(d.getHours())+':'+pad(d.getMinutes());
    const label=unit>=DAY?date:clock;
    bins.push({...bucket(),index:bins.length,startMs:t,endMs:t+unit,granularity:unit>=DAY?'day':unit===HOUR?'hour':'minute',
      stepMinutes:unit/60000,label,fullLabel:unit>=DAY?date:date+' '+clock});
  }
  for (const r of rows) {
    const bin=bins[Math.floor((r.at-start)/unit)];
    if (bin) add(bin,r,false);
  }
  return bins.map(b=>({...finish(b),tokens:b.totalTokens}));
}

export function consumption(rows,range,id,titles=new Map(),revision=1,now=Date.now()) {
  const all=bucket(),session=bucket(),convs=new Map(),projects=new Map(),selected=[];
  const monthly=Array.from({length:12},()=>bucket()),year=new Date(now).getFullYear();
  for (const r of rows) {
    const d=new Date(r.at);
    if (d.getFullYear()===year) add(monthly[d.getMonth()],r);
    if (r.at<range.startMs || r.at>range.endMs) continue;
    selected.push(r);
    add(all,r);
    if (r.id===id) add(session,r);
    if (!convs.has(r.id)) convs.set(r.id,{...bucket(),cascadeId:r.id,title:titles.get(r.id)||'Codex · '+r.id.slice(-8),
      appSource:'codex',sourceName:'Codex'});
    if (!projects.has(r.project)) projects.set(r.project,{...bucket(),workspaceKey:r.project,label:r.project,workspacePath:r.project});
    add(convs.get(r.id),r);
    add(projects.get(r.project),r);
  }
  const account=finish(all);
  const top=map=>[...map.values()].map(finish).sort(rank).slice(0,30);
  const sourcesBreakdown=account.calls?[{...account,key:'codex',name:'Codex',appSource:'codex',sourceName:'Codex'}]:[];
  const modelBreakdown=account.models;
  return {modelBreakdown,consumption:{revision,selectedRange:range,session:finish(session),account,
    trendSeries:trend(range,selected),topConversations:top(convs),topWorkspaces:top(projects),
    monthlyYear:year,monthlySeries:monthly.map((m,i)=>({...finish(m),month:i+1})),sourcesBreakdown,modelCongestion:[]}};
}

export function catalog(rows,titles) {
  const list=new Map();
  for (const r of rows) {
    if (!list.has(r.id)) list.set(r.id,{cascadeId:r.id,title:titles.get(r.id)||'Codex · '+r.id.slice(-8),
      workspaceName:r.project,stepCount:0});
    const c=list.get(r.id);
    c.stepCount++;
    c.totalStepCount=c.stepCount;
    c.lastModifiedMs=r.at;
    c.lastModifiedTime=new Date(r.at).toISOString();
    c.modelShort=r.model;
    c.modelUpstream=r.model;
  }
  return [...list.values()].sort((a,b)=>b.lastModifiedMs-a.lastModifiedMs);
}

// Both Cockpit indexes can contain the same call. Match one-to-one on session,
// input/output and completion time; prefer service timing and preserve project labels.
function matchCalls(base,extra,sessionKey,merge,keep) {
  const key=r=>[sessionKey?r.id:'',r.total,r.out].join(':');
  const positions=new Map(),result=base.slice();
  for (let i=0;i<base.length;i++) {
    const k=key(base[i]);
    if (!positions.has(k)) positions.set(k,[]);
    positions.get(k).push(i);
  }
  for (const r of extra) {
    const group=positions.get(key(r))||[];
    let choice=-1,distance=r.total>0 && r.out>0?120001:1501;
    for (let j=0;j<group.length;j++) {
      const prev=base[group[j]];
      if (prev.cached!==r.cached) continue;
      const delta=Math.abs(prev.at-r.at);
      if (delta<distance) { choice=j;distance=delta; }
    }
    if (choice<0) {
      if (keep(r)) result.push(r);
      continue;
    }
    const [index]=group.splice(choice,1);
    result[index]=merge(base[index],r);
  }
  return result.sort((a,b)=>a.at-b.at);
}

export function combineUsage(indexed,service) {
  if (!service.length) return indexed;
  const project=new Map(indexed.map(r=>[r.id,r.project]));
  const extra=service.map(r=>({...r,project:project.get(r.id)||r.project,service:true}));
  return matchCalls(indexed,extra,true,(old,row)=>({...old,...row}),()=>true);
}

export function mergeSession(indexed,live) {
  // Only the detail view can include calls that Cockpit has not indexed yet.
  return matchCalls(indexed,live,false,(r,sample)=>({...r,at:sample.at,tps:r.tps??sample.tps,
    duration:r.duration??sample.duration,thinking:sample.thinking,turn:sample.turn}),()=>true);
}

export function conversation(id,title,rows,tracker,details=true) {
  const total=bucket();
  const last=rows.at(-1);
  const model=last?.model||'Codex';
  const speeds=rows.map(r=>r.tps).filter(x=>Number.isFinite(x)&&x>0);
  const ttfts=rows.map(r=>r.ttft).filter(x=>Number.isFinite(x)&&x>0);
  const avgTtft=ttfts.length?ttfts.reduce((a,b)=>a+b,0)/ttfts.length:null;
  const avg=speeds.length?speeds.reduce((a,b)=>a+b,0)/speeds.length:null;
  const max=tracker?.contextWindow||0,used=last?.total||0;
  const context={totalTokens:used,limitTokens:max,compactionLimitTokens:max,compactionUsedTokens:used,
    usedPct:max?pct(used,max):0,userInputTokens:last?.input||0,assistantTokens:last?.out||0,toolResultsTokens:last?.cached||0};
  const steps=[];
  let turn=0,prev;
  for (let i=0;i<rows.length;i++) {
    const r=rows[i];
    add(total,r);
    const start=i===0 || r.turn!==prev;
    if (start) turn++;
    prev=r.turn;
    if (!details && i<rows.length-36) continue;
    steps.push({...modelFields(r.model),stepIndex:i+1,agentCascadeId:id,agentId:'main',agentKind:'main',
      agentOrdinal:0,agentIndex:0,isSubagent:false,agentBadge:'主',agentLabel:'Codex',
      tokPerSec:r.tps??null,ttftSec:r.ttft??null,totalDurationSec:r.duration??null,contextTokens:r.total,
      streamTokPerSec:r.streamTps??null,nativeStreamSec:r.stream??null,streamDurationSec:r.stream??null,
      inputTokens:r.input,cacheReadTokens:r.cached,outputTokens:r.out,thinkingTokens:r.thinking||0,
      responseTokens:r.out-(r.thinking||0),cacheHitPct:pct(r.cached,r.input+r.cached),
      costUsd:r.cost??null,unpriced:r.cost==null,createdAtMs:r.at,turnIndex:turn,rootTurnIndex:turn,
      isTurnStart:start,isRootTurnStart:start});
  }
  for (const st of steps) st.isLatestTurn=st.isRootLatestTurn=st.turnIndex===turn;
  const summary=finish(total);
  const running=Boolean(tracker?.running && Date.now()-tracker.lastEvent<15*60000);
  const agent={...summary,agentId:'main',cascadeId:id,isMain:true,agentKind:'main',agentOrdinal:0,index:0,
    title,role:'Codex',badgeText:'主',stepCount:rows.length,totalStepsAllAgents:rows.length,
    isRunning:running,speedSampleCount:speeds.length,speedSummary:{sampleCount:speeds.length,excludedCount:rows.length-speeds.length},
    latestTokPerSec:last?.tps??null,avgTokPerSec:avg,latestOutputTokens:last?.out??0,
    latestThinkingTokens:last?.thinking??0,latestTtftSec:last?.ttft??null,avgTtftSec:avgTtft,
    ttftSummary:{avgSec:avgTtft,sampleCount:ttfts.length},latestStreamTokPerSec:last?.streamTps??null,latestStreamSec:last?.stream??null,
    latestStepCostUsd:last?.cost??null,sessionCostUsd:summary.unpricedCalls===rows.length?null:summary.costUsd,
    latestCacheHitPct:steps.at(-1)?.cacheHitPct??null,sessionCacheHitPct:summary.cacheHitPct,
    latestPromptTokens:(last?.input||0)+(last?.cached||0),latestModelLabel:model,latestModelShort:model,
    latestRawModel:model,latestUpstreamModel:model,activeModelLabel:model,activeModelShort:model,activeModelUpstream:model,
    sessionUnpricedCalls:summary.unpricedCalls,modelBreakdown:summary.models,context,recentSteps:steps.reverse(),sparklineSteps:steps.slice(0,36)};
  return {...agent,hasSubagents:false,agents:[{...agent,recentSteps:[]}],aggregated:{...agent,agentId:'all',recentSteps:[]}};
}
