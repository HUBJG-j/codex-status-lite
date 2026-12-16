// Reproducible update drills: no real app shutdowns, accounts, or filesystem changes.
import assert from 'node:assert/strict';
import {DesktopLink,chooseTarget,trustedTarget} from './desktop.mjs';
import {CockpitData,client} from './cockpit.mjs';
import {accountList,binding,memberList,normalizeQuota,CACHE_TTL} from './compat.mjs';
import {sameDaemon,installDir} from './process-state.mjs';
import path from 'node:path';
import {summary} from './status.mjs';
import {Monitor} from './monitor.mjs';

assert.match(summary(null,false),/未运行/);
assert.match(summary({time:'invalid'},true),/尚未收到/);
assert.match(summary({time:new Date().toISOString(),state:'floating-fallback',anchor:'floating'},true),/窗口角落/);
const target=port=>({type:'page',url:'app://-/index.html',webSocketDebuggerUrl:'ws://127.0.0.1:'+port+'/devtools/page/monitor-test'});
assert.ok(trustedTarget(target(12345),12345));
assert.ok(!trustedTarget({...target(12345),url:'https://example.invalid/'},12345));
assert.ok(!trustedTarget({...target(12345),webSocketDebuggerUrl:'ws://other.invalid:12345/devtools/page/other'},12345));
assert.ok(!trustedTarget(target(12345),23456));
assert.ok(!trustedTarget({...target(12345),type:'worker'},12345));
assert.equal((await chooseTarget([12345,23456],async port=>[target(port)],async row=>row.webSocketDebuggerUrl.includes('23456'))).port,23456);
assert.equal(await chooseTarget([12345],async()=>[],async()=>true),null);
assert.ok(sameDaemon('node.exe "'+path.join(installDir,'daemon.mjs')+'"'));
assert.ok(!sameDaemon('node.exe "'+path.join(installDir,'unrelated.mjs')+'"'));
assert.ok(!sameDaemon('node.exe "'+path.join(installDir,'daemon.mjs')+'" --unrelated'));

let endpoint=null,mounts=0,valid=true;
const linked=new DesktopLink({
  version:17,script:()=>'local-view',discover:async()=>endpoint,
  connect:page=>({
    ready:()=>page.live,close:()=>{page.closed=true;},
    poll:async()=>page.data,
    identify:async()=>valid,
    mount:async(code,version)=>{assert.equal(code,'local-view');mounts++;page.data={version,intact:true,anchor:'titlebar'};},
    deliver:async()=>{if (!page.live) throw new Error('closed');}
  })
});
assert.equal(await linked.poll(),null);
assert.equal(linked.state,'waiting-for-codex');
endpoint={live:true};
assert.equal((await linked.poll()).version,17);
await linked.poll();
assert.equal(mounts,1);
endpoint.data.intact=false;
await linked.poll();
assert.equal(mounts,2);
endpoint.data=null;
await linked.poll();
assert.equal(mounts,3);
endpoint.live=false;
const retired=endpoint;
endpoint=null;
assert.equal(await linked.poll(),null);
assert.equal(retired.closed,true);
for (let i=0;i<12;i++) await linked.poll();
assert.equal(linked.delay(),20000);
endpoint={live:true};
valid=false;
await assert.rejects(()=>linked.poll(),/unrecognized-page/);
assert.equal(mounts,3);
valid=true;
endpoint={live:true};
await linked.poll();
assert.equal(mounts,4);
assert.equal(linked.failures,0);
endpoint.data.anchor='floating';
await linked.poll();
assert.equal(linked.state,'floating-fallback');
endpoint.live=false;
await assert.rejects(()=>linked.deliver([]),/closed/);
assert.equal(linked.current,null);

let now=1800000000000;
assert.equal(accountList({data:{accounts:[{account_id:'A',plan_type:'plus'}]}})[0].id,'A');
assert.deepEqual(binding({data:{bound_account_id:'__api_service__'}}),{boundAccountId:'__api_service__'});
assert.equal(memberList({members:[{account_id:'A',is_paused:true}]})[0].paused,true);
assert.throws(()=>memberList({accounts:[{id:'A'}]}),/unknown-member-state/);
assert.throws(()=>binding({unknown:true}),/unsupported-binding/);
assert.throws(()=>accountList({items:[{unknown:true}]}),/unsupported-account/);
const raw={account_id:'A',quota:{status:'available',updated_at:now/1000,data:{
  primary:{window_minutes:300,used_percent:73,reset_at:new Date(now+3600000).toISOString()},
  secondary:{window_minutes:10080,remaining_percent:'66%',resets_at:(now+5*86400000)/1000}}}};
const normalized=normalizeQuota(raw,'A');
assert.equal(normalized.data.hourly.remainingPercent,27);
assert.equal(normalized.data.weekly.remainingPercent,66);
assert.equal(normalized.updatedAt,now);
assert.throws(()=>normalizeQuota(raw,'B'),/mismatch/);
assert.throws(()=>normalizeQuota({status:'available',hourly:{remainingPercent:300}},'A'),/unsupported-quota/);
assert.throws(()=>normalizeQuota({status:'available',hourly:{remainingPercent:20,windowMinutes:60}},'A'),/unsupported-quota/);

let stage='ok',called=0;
const cli={
  list:async()=>{called++;if (stage==='offline') throw Error('installing'); return [{id:'A',plan:'Plus'}];},
  members:async()=>{if (stage==='offline'||stage==='members') throw Error('busy');
    return stage==='unbound'?[]:[{accountId:'A',paused:false}];},
  status:async()=>{if (stage==='offline') throw Error('missing');
    return {boundAccountId:stage==='direct'?'A':'__api_service__'};},
  quota:async()=>{if (stage==='quota') throw Error('retry'); return raw;}
};
const c=new CockpitData(cli,{now:()=>now,history:()=>[],native:async()=>null});
c.updateUsage=()=>{};
const m=new Monitor(c);
const get=()=>m.respond({masked:true},'',new Map(),()=>null,now);
await Promise.all([c.refresh(),c.refresh(),c.refresh()]);
assert.equal(called,1);
assert.equal(get().apiPool.groups[0].weekly,66);
assert.equal(get().quotas.meta.isStale,false);
for (const fault of ['quota','members','offline']) {
  now+=20000;stage=fault;
  await c.refresh();
  assert.equal(get().apiPool.active,true);
  assert.equal(get().apiPool.count,1);
  assert.equal(get().apiPool.groups[0].hourly,27);
  assert.equal(get().apiPool.stale,true);
  assert.equal(get().quotas.meta.isStale,true);
  assert.ok(c.issue);
}
now+=CACHE_TTL+1;
await c.refresh();
assert.equal(c.accounts.length,0);
assert.equal(c.members,null);
assert.equal(c.boundId,null);
assert.equal(c.stale,true);
stage='ok';now+=5100;
await c.refresh();
assert.equal(c.stale,false);
assert.equal(get().apiPool.count,1);
assert.equal(c.issue,'');
stage='unbound';now+=16000;
await c.refresh();
assert.equal(get().apiPool.count,0);
assert.equal(get().apiPool.known,true);
stage='direct';now+=16000;
await c.refresh();
assert.equal(get().apiPool.active,false);
assert.ok(get().cockpitAccounts[0].isCurrent);

const originalNow=Date.now;
let exe='old-cli',last='';
try {
  Date.now=()=>now;
  const movable=client(undefined,()=>exe,async (file,args)=>{
    last=file;
    assert.deepEqual(args,['account','list','codex','--json']);
    if (file!==exe) throw Error('Moved');
    return {stdout:'{"accounts":[{"id":"one"}]}'};
  });
  await movable.list();
  exe='new-cli';
  await assert.rejects(()=>movable.list());
  now+=5000;
  await movable.list();
  assert.equal(last,exe);
} finally {Date.now=originalNow;}
console.log('OK: desktop restart/remount, page identity, stale PID, CLI move, schema aliases, timed cache, outage and binding recovery');
