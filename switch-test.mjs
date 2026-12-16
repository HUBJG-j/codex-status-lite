import assert from 'node:assert/strict';
import {CockpitData,client} from './cockpit.mjs';
import {SwitchRefresh} from './switch-refresh.mjs';
import {displaySnapshot} from './dragon-bridge.mjs';
import {choosePetQuota} from './dragon-quota.mjs';
import {summary} from './status.mjs';

const api='__api_service__';
const start=1800000000000;
let now=start;
function quota(id,remaining=75,at=now-600000) {
  return {accountId:id,quota:{updatedAt:at,status:'available',data:{
    hourly:{remainingPercent:remaining,resetAt:now+3600000},weekly:{remainingPercent:90,resetAt:now+7*86400000}
  }}};
}
const list=['A','B','C','outside'].map(id=>({id,plan:'Plus'}));
const members=list.slice(0,3).map(({id})=>({accountId:id,sourceAccountId:id,paused:false}));
const route=(id,account,ts=now)=>({id,account,ts});
function scenario(initial='A',enabled=true) {
  const data={active:initial,usage:[],blocked:false,failed:false,wrongOwner:false,fresh:false,
    fetched:new Map(),attempts:[],members,local:[],statusCount:0};
  const cli={
    list:async()=>list,
    members:async()=>data.members,
    status:async()=>{
      data.statusCount++;
      if (data.blocked) throw Error('restarting');
      return {boundAccountId:data.active};
    },
    quota:async id=>{
      data.local.push(id);
      return data.fetched.get(id)||quota(id,75,data.fresh?now:now-600000);
    },
    refreshQuota:async id=>{
      data.attempts.push(id);
      if (data.failed) throw Error('busy');
      if (data.wrongOwner) return quota('outside',1,now);
      const result=quota(id,id==='A'?12:id==='B'?31:47,now);
      data.fetched.set(id,result);
      return result;
    }
  };
  const source=new CockpitData(cli,{refreshOnSwitch:enabled,history:()=>[],native:async()=>null,
    activity:()=>String(data.usage.at(-1)?.ts||0),now:()=>now});
  source.updateUsage=()=>{source.serviceUsage=data.usage;};
  const step=async(dt=4100)=>{now+=dt;await source.refresh();};
  return {source,data,cli,step};
}

{
  const {source,data,step}=scenario();
  await step();
  assert.equal(source.boundId,'A');
  assert.deepEqual(data.attempts,[]);
  const localReads=data.local.length;
  await step();
  assert.equal(data.local.length,localReads);
  data.active='B';
  now+=4000;
  await Promise.all([source.refresh(),source.refresh(),source.refresh()]);
  assert.deepEqual(data.attempts,['B','A']);
  assert.equal(source.accounts[0].id,'B');
  assert.equal(source.accounts.find(a=>a.id==='A').quota.data.hourly.remainingPercent,12);
  assert.equal(source.switches.last.incoming,1);
  assert.equal(source.switches.last.outgoing,1);
  assert.equal(source.switches.last.refreshed,2);
  assert.equal(source.switches.report.events,1);
  assert.equal(source.accounts[0].quota.data.hourly.remainingPercent,31);
  assert.equal(source.switches.last.state,'refreshed');
  assert.equal(source.gate.reason,'account-switch');
  const handoff=displaySnapshot(source,now);
  const old={fetchedAtMs:now-50000,primary:{remainPct:97}};
  const current={...old,fetchedAtMs:now+1000};
  assert.equal(choosePetQuota(old,handoff,now,()=>'-').primary.remainPct,31);
  assert.equal(choosePetQuota(current,handoff,now,()=>'-'),current);
  assert.equal(choosePetQuota(old,{...handoff,at:now-61000},now,()=>'-').primary,null);
  assert.doesNotMatch(JSON.stringify(handoff),/accountId|email|session|boundId/);
  await step(18000);
  assert.deepEqual(data.attempts,['B','A']);
  data.active='A';
  await step();
  data.active='B';
  await step();
  assert.deepEqual(data.attempts,['B','A']);
  assert.equal(source.switches.last.state,'fresh-cache');
  data.active='C';data.fresh=true;
  await step();
  assert.deepEqual(data.attempts,['B','A']);
  assert.equal(source.switches.report.events,4);
  assert.match(summary({time:new Date().toISOString(),state:'connected',switchRefresh:source.switches.report},true),/直连账号/);
}
{
  const {source,data,step}=scenario(api);
  data.usage=[route('s1','A',now-10000),route('s2','B',now-9000)];
  await step();
  assert.deepEqual(data.attempts,[]);
  data.usage.push(route('s1','A'),route('s3','C'));
  await step();
  data.usage.push(route('s2','B'));
  await step();
  assert.deepEqual(data.attempts,[],'different concurrent conversations are not transitions');
  data.usage.push(route('s1','C'),route('s2','C'));
  await step();
  assert.deepEqual(data.attempts,['C','A','B']);
  assert.equal(source.switches.report.last.kind,'api');
  assert.equal(displaySnapshot(source,now).hourly.remaining,90);
  assert.equal(displaySnapshot(source,now).weekly.remaining,270);
  data.usage.push(route('s1','outside'));
  await step();
  data.members=members.map(m=>({...m,paused:m.accountId==='B'}));
  data.usage.push(route('s1','B'));
  await step();
  assert.deepEqual(data.attempts,['C','A','B']);
  data.usage=[route('s1','A',now-600000)];
  await step();
  assert.deepEqual(data.attempts,['C','A','B'],'a log truncation does not replay old requests');
  data.usage.push(route('s1','C'));
  await step();
  assert.deepEqual(data.attempts,['C','A','B'],'suppressed repeat on same account');
}
{
  const {source,data,step}=scenario();
  await step();
  data.usage=[route('s','B',now-10000)];
  data.active=api;
  await step();
  assert.deepEqual(data.attempts,['A'],'leaving direct refreshes A, not the API sentinel');
  data.usage.push(route('s','B'));
  await step();
  assert.deepEqual(data.attempts,['A','B']);
  data.active='C';
  await step();
  assert.equal(source.boundId,'C');
  assert.deepEqual(data.attempts,['A','B','C']);
}
{
  const {data,step}=scenario();
  await step();
  data.active=api;
  data.usage=[route('after-switch','C',now+1800)];
  await step();
  assert.deepEqual(data.attempts,['C','A']);
}
{
  const {data,step}=scenario(api,false);
  await step();
  data.active='B';
  await step(16000);
  assert.deepEqual(data.attempts,[],'the independent view never asks for a live refresh');
}
{
  const {source,data,step}=scenario();
  await step();
  data.blocked=true;data.active='B';
  await step(16000);
  assert.deepEqual(data.attempts,[]);
  data.blocked=false;data.wrongOwner=true;
  await step(6000);
  assert.equal(source.switches.last.state,'failed');
  assert.equal(source.accounts[0].quota.data.hourly.remainingPercent,75);
  data.active='C';data.wrongOwner=false;
  await step();
  assert.equal(source.switches.last.state,'coalesced');
  await step(350000);
  assert.deepEqual(data.attempts,['B'],'never loop/replay after a rejected refresh');
}
{
  const {data,step,source}=scenario();
  await step();
  data.active='B';data.failed=true;
  await step();
  assert.equal(source.switches.last.state,'failed');
  await step(16000);
  assert.deepEqual(data.attempts,['B']);
}
{
  const sw=new SwitchRefresh({now:()=>now});
  const {cli,data}=scenario();
  await sw.sync(cli,list,members,'A',[]);
  await sw.sync(cli,list,members,'B',[]);
  assert.equal(sw.last.state,'superseded');
  assert.deepEqual(data.attempts,[]);
  assert.ok(!JSON.stringify(sw.report).includes('accountId'));
}
{
  const args=[];
  const c=client('test-cli',undefined,async(file,params)=>{
    args.push(params);
    return {stdout:JSON.stringify(quota('B',55,now))};
  });
  await c.quota('B');
  await c.refreshQuota('B');
  assert.deepEqual(args,[['account','quota','codex','B','--json'],['account','quota','codex','B','--refresh','--json']]);
}
{
  const {source,data,step}=scenario(api);
  data.usage=[route('first','A',now-3000),route('second','A',now-2000)];
  await step();
  data.usage.push(route('first','B'),route('second','C'));
  await step();
  assert.deepEqual(data.attempts,['B','C','A'],'shared outgoing account is queried once');
  assert.equal(source.switches.last.outgoing,1);
  assert.equal(source.switches.last.incoming,2);
  assert.equal(source.switches.last.targets,3);
  assert.equal(source.switches.last.refreshed,3);
  assert.equal(source.switches.events,2);
  assert.equal(displaySnapshot(source,now).hourly.remaining,90);
  assert.equal(source.accounts.find(a=>a.id==='outside').quota.data.hourly.remainingPercent,75);
}
{
  const {source,data,step}=scenario(api);
  data.usage=[route('one','A',now-5000)];
  await step();
  data.usage.push(route('one','B',now-2000),route('one','C',now-1000));
  await step();
  assert.equal(source.switches.events,2);
  assert.equal(data.attempts.length,3);
  assert.deepEqual([...data.attempts].sort(),['A','B','C']);
}
{
  const {source,data,step}=scenario(api);
  data.usage=[route('one','A',now-1000)];
  data.fetched.set('A',quota('A',99,now-15000));
  data.fetched.set('B',quota('B',81,now));
  await step();
  data.usage.push(route('one','B'));
  await step();
  assert.deepEqual(data.attempts,['A'],'outgoing pre-consumption cache is not final');
  assert.equal(source.switches.last.cached,1);
  assert.equal(source.switches.last.refreshed,1);
  assert.equal(source.accounts.find(x=>x.id==='A').quota.data.hourly.remainingPercent,12);
}
{
  const {data,step,source}=scenario(api);
  data.usage=[route('chat','A',now-3000)];
  await step();
  data.members=members.map(m=>({...m,paused:m.accountId==='A'}));
  data.usage.push(route('chat','B'));
  await step();
  assert.deepEqual(data.attempts,['B'],'no extra request for paused departing member');
  assert.equal(source.switches.last.outgoing,0);
}
{
  const {data,step,source,cli}=scenario();
  await step();
  data.active='B';
  const refresh=cli.refreshQuota;
  cli.refreshQuota=async id=>{
    if (id==='A') throw Error('offline');
    return refresh(id);
  };
  await step();
  assert.equal(source.switches.last.state,'failed');
  assert.equal(source.switches.last.refreshed,1);
  assert.equal(source.switches.last.failed,1);
  assert.equal(source.accounts[0].id,'B');
  assert.equal(source.accounts[0].quota.data.hourly.remainingPercent,31);
  assert.equal(source.accounts.find(a=>a.id==='A').quota.data.hourly.remainingPercent,75);
  assert.equal(displaySnapshot(source,now).hourly.remaining,31);
}
{
  const {data,step}=scenario(api);
  data.usage=[route('chat','B',now-1000)];
  await step();
  data.active='C';
  await step();
  assert.deepEqual(data.attempts,['C','B'],'leaving API mode with a single recent owner');
}
{
  const {data,step}=scenario(api);
  data.usage=[route('chat-1','A',now-1000),route('chat-2','B',now-800)];
  await step();
  data.active='C';
  await step();
  assert.deepEqual(data.attempts,['C'],'do not guess the prior owner for ambiguous mode changes');
}
{
  const {source,data,cli,step}=scenario(api);
  const old=quota('A',93,now-18000);
  data.usage=[route('one','A',now-1000)];
  data.fetched.set('A',old);
  data.fetched.set('B',quota('B',78,now));
  await step();
  data.usage.push(route('one','B'));
  cli.refreshQuota=async()=>old;
  await step();
  assert.equal(source.switches.last.state,'failed','stale pre-request result must not be called refreshed');
  assert.equal(source.switches.last.cached,1);
  assert.equal(source.switches.last.failed,1);
}
console.log('OK: incoming and outgoing direct/API balances, shared accounts, rapid changes, fresh cache, paused members, failures, no startup replay');
