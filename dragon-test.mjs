import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {displaySnapshot,DisplayPublisher} from './dragon-bridge.mjs';
import {choosePetQuota,poolText} from './dragon-quota.mjs';
import {RefreshGate} from './refresh-gate.mjs';
import {CockpitData} from './cockpit.mjs';

const now=1800000000000;
const original={planType:'Direct',primary:{remainPct:31},secondary:{remainPct:66}};
const format=ms=>String((ms-now)/60000)+'m';
const accounts=Array.from({length:4},(_,i)=>({
  id:'opaque-id-'+i,email:'private-address-'+i,subscriptionTier:'Plus',
  quota:{status:'available',updatedAt:now,data:{
    hourly:{remainingPercent:[60,80,0,95][i],resetAt:now+(5-i)*60000},
    weekly:{remainingPercent:[98,81,75,100][i],resetAt:now+(10-i)*60000}
  }}
}));
const source={accounts,updated:now,lastSuccess:now,boundId:'__api_service__',
  members:accounts.slice(0,3).map(a=>({accountId:a.id,paused:false})),
  native:{labels:['PLUS','3','5h','132%','周','249%'],health:{available:2,total:3,cooling:1}}};
const snapshot=displaySnapshot(source,now);
const map=(state,at=now)=>choosePetQuota(original,state,at,format);
const q=map(snapshot);
assert.equal(q.planType,'API 池 ×3');
assert.equal(q.primary.remainPct,132);
assert.equal(q.secondary.remainPct,249);
assert.equal(q.primary.capacityPct,300);
assert.equal(q.primary.usedPct,56);
assert.equal(q.secondary.usedPct,17);
assert.equal(q.primary.resetCountdown,'下次 3m');
assert.equal(q.secondary.resetCountdown,'下次 8m');
assert.match(poolText(q).join(' '),/249% \/ 300%/);
assert.equal(q.credits,null);
assert.equal(map(displaySnapshot({...source,boundId:accounts[0].id},now)),original);
assert.equal(map({...snapshot,mode:'unknown'}).primary,null);
assert.equal(map({...snapshot,at:now-61000}).secondary,null);
assert.equal(map({...snapshot,hourly:{remaining:301}}).primary,null);
assert.equal(map({...snapshot,hourly:{remaining:30,nextResetAt:now-1}}).primary,null);
assert.equal(map({...snapshot,stale:true,lastSuccess:now-301000}).primary,null);
assert.equal(map({...snapshot,stale:true,lastSuccess:now-5000}).stale,true);
assert.equal(map(displaySnapshot({...source,members:[]},now)).primary,null);
assert.equal(map(displaySnapshot({...source,members:null},now)).primary,null);
const fallback=displaySnapshot({...source,native:null},now);
assert.equal(fallback.hourly.remaining,140);
assert.equal(fallback.weekly.remaining,254);
const paused=displaySnapshot({...source,native:null,members:source.members.map((a,i)=>({...a,paused:i===0}))},now);
assert.equal(paused.hourly.remaining,80);
assert.equal(paused.weekly.remaining,156);
assert.equal(map(paused).secondary.capacityPct,300);
const dir=mkdtempSync(path.join(tmpdir(),'quota-handoff-'));
try {
  const file=path.join(dir,'local-display.json');
  const writer=new DisplayPublisher(file);
  assert.equal(writer.publish(source,now),true);
  assert.equal(writer.publish(source,now+1000),false);
  const handoff=readFileSync(file,'utf8');
  assert.doesNotMatch(handoff,/private|opaque|email|accountId/i);
  assert.equal(JSON.parse(handoff).weekly.remaining,249);
  assert.equal(writer.publish({...source,boundId:accounts[0].id},now+2000),true);
  assert.equal(JSON.parse(readFileSync(file,'utf8')).mode,'direct');
} finally {rmSync(dir,{recursive:true,force:true});}

const gate=new RefreshGate();
gate.observe('a',now);
assert.equal(gate.due(now,0),true);
gate.observe('b',now+900);
assert.equal(gate.due(now+900,now),false);
assert.equal(gate.due(now+3500,now),true);
assert.equal(gate.reason,'local-change');
gate.schedule([{quota:{data:{hourly:{resetAt:now+8700}}}}],now);
gate.observe('b',now+8700);
assert.equal(gate.due(now+8700,now+3500),true);
assert.equal(gate.due(now+13000,now+8700),false);
assert.equal(gate.due(now+24000,now+8700),true);
assert.equal(gate.reason,'heartbeat');
let tick=now,activity='before',reads=0;
const local=new CockpitData({
  list:async()=>[{id:'one',plan:'plus'}],members:async()=>[{accountId:'one',paused:false}],
  status:async()=>({boundAccountId:'__api_service__'}),
  quota:async(...args)=>{assert.deepEqual(args,['one']);reads++;return {accountId:'one',quota:accounts[0].quota};}
},{now:()=>tick,activity:()=>activity,history:()=>[],native:async()=>null});
local.updateUsage=()=>{};
await local.refresh();
tick+=4000;
await local.refresh();
assert.equal(reads,1);
activity='after-request';
await local.refresh();
assert.equal(reads,2);
assert.equal(local.gate.reason,'local-change');
await Promise.all([local.refresh(),local.refresh()]);
assert.equal(reads,2);
console.log('OK: conditional local refresh, API pool >100%, direct restore, reset, expiry, masked handoff, gauge ratio');
