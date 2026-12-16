import assert from 'node:assert/strict';
import './update-test.mjs';
import './dragon-test.mjs';
import './switch-test.mjs';
import {mkdtempSync,writeFileSync,appendFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {SessionTracker} from './daemon.mjs';
import {publicAccounts,readAccounts,poolFromQuota,readUsage,readHistory} from './cockpit.mjs';
import {parsePoolGroups,preparePool,quotaTone} from './pool.mjs';
import {readServiceUsage} from './cockpit.mjs';
import {combineUsage,consumption,normalizeUsage,mergeSession,rangeFor,conversation} from './analytics.mjs';
import {Monitor} from './monitor.mjs';
import {buildPanelScript,referenceAssets} from './panel.mjs';

const now=new Date(2026,10,9,15,35,0).getTime(),sec=now/1000;
const tmp=mkdtempSync(path.join(tmpdir(),'codex-monitor-check-'));
try {
  const u=new DatabaseSync(path.join(tmp,'codex_session_usage.sqlite'));
  u.exec('CREATE TABLE session_usage_events(session_id, model, timestamp, input_tokens,cached_input_tokens,output_tokens);');
  const put=u.prepare('INSERT INTO session_usage_events VALUES (?,?,?,?,?,?)');
  put.run('one','model1',sec-300,100,80,30);
  put.run('one','model1',sec-3600,50,10,5);
  put.run('two','model2',sec-2*86400,40,10,6);
  u.close();
  const q=new DatabaseSync(path.join(tmp,'codex-quota-history-v1.sqlite'));
  q.exec('CREATE TABLE quota_samples(account_id,observed_at,short_remaining,weekly_remaining);');
  q.prepare('INSERT INTO quota_samples VALUES(?,?,?,?)').run('opaqueA',now-60000,10,44);
  q.close();
  const source=readUsage(tmp);
  const rows=normalizeUsage(source);
  assert.equal(rows.length,3);
  assert.equal(rows[2].input,20);
  const today=rangeFor('today',now);
  assert.equal(new Date(today.startMs).getHours(),0);
  const summary=consumption(rows,today,'one',new Map(),1,now).consumption;
  assert.equal(summary.account.totalTokens,185);
  assert.equal(summary.account.cacheReadTokens,90);
  assert.equal(summary.account.cacheHitPct,60);
  assert.equal(summary.account.inputTokens,60);
  assert.equal(summary.account.calls,2);
  assert.equal(summary.trendSeries.reduce((s,b)=>s+b.tokens,0),185);
  assert.equal(summary.monthlySeries[10].totalTokens,231);
  assert.equal(summary.topConversations[0].calls,2);
  assert.equal(consumption(rows,rangeFor('7d',now),'one').consumption.account.calls,3);
  assert.equal(consumption(rows,rangeFor('custom',now,null,0,now,now-600000),'one').consumption.account.calls,1);
  const quota={status:'available',updatedAt:sec,data:{hourly:{remainingPercent:0,resetAt:sec+1800},
    weekly:{remainingPercent:64,resetAt:now+86400000}}};
  const expired=poolFromQuota(quota,now+1800000);
  assert.equal(expired.remainingPct,undefined);
  assert.equal(expired.weeklyRemainingPct,64);
  assert.equal(poolFromQuota(quota,now).usedPct,100);
  assert.equal(poolFromQuota({status:'available',data:{hourly:{remainingPercent:150}}},now).has5h,false);
  const cli={
    list:async()=>['opaqueB','opaqueA','opaqueC','opaqueD','opaqueE'].map((id,i)=>({id,email:'Label'+(i||1),plan:'plus',tags:['private-tag']})),
    status:async()=>({boundAccountId:'opaqueA'}),
    quota:async id=>{
      if (id==='opaqueD') throw Error('offline');
      if (id==='opaqueE') return {accountId:'wrong',quota};
      return {accountId:id,quota};
    }
  };
  const accounts=await readAccounts(cli,()=>readHistory(tmp));
  const state=publicAccounts(accounts,now,true);
  const text=JSON.stringify(state);
  assert.equal(state.cockpitAccounts.length,5);
  assert.ok(state.cockpitAccounts[0].isCurrent);
  assert.equal(state.account.email,'账号 02');
  assert.equal(state.cockpitQuotas['账号 04'].pools.length,0);
  assert.equal(state.cockpitQuotas['账号 05'].pools.length,0);
  assert.equal(state.quotaHistory['账号 02'].pools.Codex.points.length,2);
  assert.equal(state.quotas.activePool.weeklyUsedPct,36);
  assert.equal(Object.keys(publicAccounts(accounts,now).cockpitQuotas).length,5);
  assert.doesNotMatch(text,/Label\d|opaque|private-tag/);
  assert.equal(publicAccounts([],now).quotas.activePool,null);
  const bindings=[{accountId:'opaqueA',paused:false},{accountId:'opaqueC',paused:false}];
  const native={labels:['PLUS','2','5h','43%','周','142%'],health:{available:1,total:2,cooling:1}};
  const api=preparePool(accounts,bindings,native,'__api_service__','opaqueC',now);
  assert.equal(api.pool.active,true);
  assert.equal(api.pool.official,true);
  assert.equal(api.pool.count,2);
  assert.equal(api.pool.health.cooling,1);
  assert.equal(api.ordered.filter(x=>x.member).length,2);
  assert.equal(api.ordered.filter(x=>x.isCurrent).length,0);
  assert.equal(api.ordered[0].member.recent,true);
  assert.equal(api.pool.groups[0].weekly,142);
  assert.equal(preparePool(accounts,bindings,null,'opaqueC',null,now).ordered[0].id,'opaqueC');
  const fallback=preparePool(accounts,bindings,null,'__api_service__',null,now);
  assert.equal(fallback.pool.groups[0].weekly,128);
  assert.equal(fallback.pool.exhausted,2);
  const disabled=preparePool(accounts,[bindings[0],{...bindings[1],paused:true}],null,'__api_service__',null,now);
  assert.equal(disabled.pool.groups[0].weekly,64);
  assert.equal(disabled.pool.paused,1);
  const unavailable=preparePool(accounts,null,native,'__api_service__',null,now);
  assert.equal(unavailable.pool.known,false);
  assert.equal(unavailable.pool.groups.length,0);
  const lost=preparePool(accounts,[...bindings,{sourceAccountId:'missing'}],native,'__api_service__',null,now);
  assert.equal(lost.pool.official,false);
  assert.equal(lost.pool.missing,1);
  assert.equal(lost.ordered.filter(x=>x.member).length,3);
  assert.equal(parsePoolGroups(['PLUS','5','5h','51%','周','339%','PRO','1','5h','20%','周','77%']).length,2);
  // Sort using the blocking window only, not the first reset of any window.
  const member=(id,h,w,hMinutes,wMinutes)=>({id,email:id,subscriptionTier:'Plus',points:[],
    quota:{status:'available',updatedAt:now,data:{
      hourly:{remainingPercent:h,resetAt:hMinutes==null?0:now+hMinutes*60000},
      weekly:{remainingPercent:w,resetAt:wMinutes==null?0:now+wMinutes*60000}
    }}});
  assert.deepEqual([0,0.01,1,15,30,30.1,100,null,undefined,NaN,-1].map(x=>quotaTone(x)),
    ['empty','low','low','low','low','good','good','muted','muted','muted','muted']);
  assert.deepEqual([0,0.5,150,151,null].map(x=>quotaTone(x,500)),['empty','low','low','good','muted']);
  const group=[
    member('both-empty',0,0,1,65),member('paused',80,40,2,4),
    member('unknown-clock',0,80,null,9),member('week-empty',60,0,1,18),
    member('outside',0,0,1,2),member('usable',1,5,90,10),
    member('hour-empty',0,75,6,500),member('unknown',null,80,4,20),
    member('usable-recent',90,10,8,15),member('expired',0,45,-1,27),
    member('tie',0,90,6,11),member('both-reverse',0,0,28,4)
  ];
  const entries=group.filter(a=>a.id!=='outside').map(a=>({accountId:a.id,paused:a.id==='paused'}));
  const byRecent=id=>preparePool(group,entries,null,'__api_service__',id,now).ordered;
  const order=byRecent('both-empty');
  assert.deepEqual(order.filter(a=>a.member).map(a=>a.id),
    ['usable','usable-recent','hour-empty','tie','week-empty','both-reverse','both-empty',
     'unknown-clock','unknown','expired','paused']);
  const toneOf=id=>order.find(a=>a.id===id).member.tone;
  assert.equal(toneOf('both-empty'),'empty');
  assert.equal(toneOf('week-empty'),'empty');
  assert.equal(toneOf('hour-empty'),'empty');
  assert.equal(toneOf('usable'),'low');
  assert.equal(toneOf('usable-recent'),'low');
  assert.equal(toneOf('paused'),'muted');
  assert.equal(toneOf('unknown'),'muted');
  assert.equal(toneOf('expired'),'muted');
  assert.equal(order.find(a=>a.id==='both-empty').member.recoveryAt,now+65*60000);
  assert.equal(order.find(a=>a.id==='both-reverse').member.recoveryAt,now+28*60000);
  assert.equal(order.find(a=>a.id==='expired').member.recoveryAt,null);
  assert.equal(byRecent('usable-recent')[0].id,'usable-recent');
  assert.equal(byRecent('tie')[2].id,'tie');
  assert.equal(preparePool(group,entries,null,'week-empty',null,now).ordered[0].id,'week-empty');
  assert.equal(group[0].id,'both-empty','sorting must not mutate the Cockpit list');
  group[0].quota.data.hourly.remainingPercent=100;
  group[0].quota.data.weekly.remainingPercent=100;
  assert.equal(byRecent('both-empty')[0].id,'both-empty','restored balances move up');
  assert.equal(byRecent('both-empty')[0].member.tone,'good');
  assert.deepEqual(parsePoolGroups(['chatgptplusplan','3','5h','4%','周','191%','plus','7','5h','123%','周','526%']),
    [{plan:'PLUS',count:10,hourly:127,weekly:717}]);
  assert.deepEqual(parsePoolGroups(['PLUS','2','5h','32.5%','周','160%','PRO','1','5h','10%','周','94%','PLUS','1','5h','4.1%','周','72%']),
    [{plan:'PLUS',count:3,hourly:36.6,weekly:232},{plan:'PRO',count:1,hourly:10,weekly:94}]);
  const db=new DatabaseSync(path.join(tmp,'codex_local_access_logs.sqlite'));
  db.exec('CREATE TABLE request_logs(request_id,timestamp,account_id,model_id,input_tokens,output_tokens,cached_tokens,latency_ms,first_response_ms,output_generation_ms,estimated_cost_usd,http_status); CREATE TABLE request_session_lookup(request_id,effective_session_id);');
  const uid='12345678-1234-1234-1234-123456789012';
  db.prepare('INSERT INTO request_session_lookup VALUES(1,?)').run(uid);
  db.prepare('INSERT INTO request_logs VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(1,now-310000,'opaqueA','model1',100,30,80,3000,1000,2000,0.013,200);
  db.close();
  const originalService=readServiceUsage(tmp);
  const service=normalizeUsage(originalService);
  const migrated=new DatabaseSync(path.join(tmp,'codex_local_access_logs.sqlite'));
  migrated.exec('ALTER TABLE request_logs RENAME COLUMN timestamp TO timestamp_ms; ALTER TABLE request_logs RENAME COLUMN first_response_ms TO ttft_ms; ALTER TABLE request_logs DROP COLUMN estimated_cost_usd; ALTER TABLE request_logs DROP COLUMN output_generation_ms;');
  migrated.close();
  const afterUpdate=normalizeUsage(readServiceUsage(tmp));
  assert.equal(afterUpdate.length,1);
  assert.equal(afterUpdate[0].ttft,1);
  assert.equal(afterUpdate[0].cost,undefined);
  assert.equal(afterUpdate[0].streamTps,undefined);
  const calls=combineUsage([{...rows.at(-1),id:uid}],service);
  assert.equal(calls.length,1);
  assert.equal(calls[0].tps,10);
  assert.equal(calls[0].streamTps,15);
  assert.equal(calls[0].ttft,1);
  assert.equal(calls[0].cost,0.013);
  assert.equal(combineUsage(rows,service).length,4);
  assert.equal(mergeSession(calls,[{...calls[0],at:now-300000}]).length,1);
  assert.equal(mergeSession(calls,[{...calls[0],at:now-300000},{...calls[0],at:now-293000}]).length,2);
  const routed=new Monitor({accounts,members:bindings,native,boundId:'__api_service__',usage:source,serviceUsage:originalService,revision:1});
  const displayed=routed.respond({kind:'telemetry',open:true,full:true,masked:true},uid,new Map(),()=>null,now);
  assert.equal(displayed.apiPool.groups[0].weekly,142);
  assert.equal(displayed.activeConversation.latestTtftSec,1);
  assert.equal(displayed.activeConversation.latestStepCostUsd,0.013);
  assert.equal(displayed.cockpitAccounts.filter(x=>x.member?.recent).length,1);
  assert.ok(!JSON.stringify(displayed).includes('opaque'));
  const event=(type,payload,ms)=>JSON.stringify({type,payload,timestamp:new Date(ms).toISOString()});
  const f=path.join(tmp,'rollout.jsonl');
  const start=event('event_msg',{type:'task_started'},now-302000);
  const token=event('token_usage_record',{model:'model1',usage:{input_tokens:100,cached_input_tokens:80,output_tokens:30,reasoning_output_tokens:4}},now-300000);
  writeFileSync(f,start+'\n'+token.slice(0,20));
  const t=new SessionTracker(f);
  assert.equal(t.calls.length,0);
  appendFileSync(f,token.slice(20)+'\n'+event('event_msg',{type:'token_count',info:{model_context_window:1000},rate_limits:{limit_id:'codex',primary:{used_percent:1}}},now-299000)+'\n');
  t.update(); t.update();
  assert.equal(t.calls.length,1);
  assert.equal(t.stats().tps,15);
  assert.equal(t.stats().cache,80);
  const merged=mergeSession(rows.filter(x=>x.id==='one'),t.calls);
  assert.equal(merged.length,2);
  const ac=conversation('one','Test',merged,t);
  assert.equal(ac.latestTokPerSec,15);
  assert.equal(ac.context.usedPct,13);
  assert.equal(ac.recentSteps[0].responseTokens,26);
  assert.equal(ac.latestTtftSec,null);
  assert.equal(ac.latestStepCostUsd,null);
  const m=new Monitor({usage:source,accounts,revision:1});
  const titles=new Map([['one','First'],['two','Second']]);
  const ask=query=>m.respond({kind:'telemetry',open:true,steps:true,full:true,masked:true,query},'one',titles,()=>t,now);
  assert.equal(ask('range=today').quotas.activePool.remainingPct,0);
  assert.equal(ask('range=today').activeConversation.stepCount,2);
  assert.equal(ask('scope=conversation&conversationId=two').activeConversation.title,'Second');
  assert.equal(ask('scope=consumption-presets').ranges.all.account.calls,3);
  assert.equal(ask('scope=consumption&range=7d').consumption.account.calls,3);
  assert.equal(ask('conversationId=unknown').activeConversation.title,'First');
  writeFileSync(f,'');
  t.update();
  assert.equal(t.calls.length,0);
  const assets=referenceAssets();
  assert.match(assets.LICENSE,/GNU GENERAL PUBLIC LICENSE/);
  const code=buildPanelScript(assets,{});
  new Function(code);
  assert.match(code,/Cockpit Tools 多账号额度/);
  assert.doesNotMatch(code,/function mountWindowOverlay\(/);
  console.log('OK: Cockpit read-only SQLite, direct/API grouping, native pool, paused/missing members, privacy, expiry, deduplication, timing, costs, totals, original UI adapter');
} finally {
  rmSync(tmp,{recursive:true,force:true});
}
