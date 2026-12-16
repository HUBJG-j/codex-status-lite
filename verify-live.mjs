// Optional read-only comparison, never print or save addresses, conversation titles, or IDs.
import {findCodexTarget,CdpClient} from './daemon.mjs';
import {client,nativePool,readAccounts} from './cockpit.mjs';
import {preparePool} from './pool.mjs';
import assert from 'node:assert/strict';

const cli=client();
const target=await findCodexTarget();
if (!target) throw new Error('Codex monitor target not found');
const c=new CdpClient(target.target.webSocketDebuggerUrl);
try {
  const status=await cli.status();
  const [accounts,members,native]=await Promise.all([
    readAccounts(cli,()=>[],Promise.resolve(status)),cli.members(),nativePool()
  ]);
  const {ordered,pool}=preparePool(accounts,members,native,status.boundAccountId,null);
  const actual=await c.evaluate('('+inspect.toString()+')()');
  assert.ok(actual,'Monitor is not mounted');
  const names=arr=>arr.map(a=>actual.masked?'账号 '+String(a.alias).padStart(2,'0'):a.email);
  const top=names(ordered.filter(a=>!pool.active || !a.member));
  const detail=names(ordered.filter(a=>pool.active && a.member));
  const equal=(a,b)=>a.length===b.length && a.every(x=>b.includes(x));
  assert.ok(equal(top,actual.top),'Top-level accounts differ from Cockpit; retry after refresh');
  assert.ok(equal(detail,actual.detail),'Nested members differ from Cockpit; retry after refresh');
  // Independently score the actual desktop DOM against the raw Cockpit windows.
  const now=Date.now(),rank=new Map(),tones={good:0,low:0,empty:0,muted:0};
  for (const a of ordered.filter(a=>pool.active && a.member)) {
    const windows=[a.quota?.data?.hourly,a.quota?.data?.weekly];
    const valid=w=>Number.isFinite(w?.remainingPercent)&&(!w.resetAt||w.resetAt>now);
    const blocked=windows.filter(w=>valid(w)&&w.remainingPercent===0);
    let value=Infinity;
    if (a.id && !a.member.paused && a.quota?.status==='available') {
      if (windows.every(w=>valid(w)&&w.remainingPercent>0)) value=0;
      else if (blocked.length && blocked.every(w=>w.resetAt>now)) value=Math.max(...blocked.map(w=>w.resetAt));
    }
    const label=names([a])[0];
    rank.set(label,value);
    const expected=a.member.paused || !a.id?'muted':blocked.length?'empty':
      value!==0?'muted':windows.some(w=>w.remainingPercent<=30)?'low':'good';
    const row=actual.colors[actual.detail.indexOf(label)];
    assert.equal(row.tone,expected,'Quota badge does not match remaining amount');
    tones[expected]++;
    for (const [i,field] of ['5h','weekly'].entries()) {
      const w=windows[i];
      if (!valid(w) || !row[field]) continue;
      assert.equal(row[field],w.remainingPercent===0?'empty':w.remainingPercent<=30?'low':'good',
        'Quota bar does not match its own window');
    }
  }
  const scores=actual.detail.map(name=>rank.get(name));
  assert.ok(scores.every((v,i)=>i===0||v>=scores[i-1]),'Pool must be available first, then earliest recovery');
  const recoveryMinutes=scores.filter(t=>t>0&&Number.isFinite(t)).map(t=>Math.ceil((t-now)/60000));
  assert.equal(actual.mode,pool.active?'api':'direct');
  assert.equal(actual.apiFirst,pool.active);
  if (!pool.active && ordered.some(a=>a.isCurrent)) assert.ok(actual.top[0]===top[0],'Bound account not first');
  assert.equal(actual.states,detail.length);
  assert.equal(actual.duplicates,0);
  assert.equal(actual.views,4);
  const groups=pool.groups.map(g=>[g.hourly,g.weekly]).flat();
  const agrees=JSON.stringify(groups)===JSON.stringify(actual.remaining);
  assert.ok(agrees,'Pool percentages changed or differ; retry after refresh');
  if (pool.health && actual.health) {
    assert.ok(actual.health.includes('可用 '+pool.health.available+'/'+pool.health.total),'Availability changed');
    if (pool.health.cooling) assert.ok(actual.health.includes('冷却 '+pool.health.cooling),'Cooldown changed');
  }
  console.log(JSON.stringify({mode:actual.mode,accounts:accounts.length,boundMembers:pool.count,topLevel:top.length,
    nested:detail.length,tones,availableFirst:scores.filter(t=>t===0).length,recoveryMinutes,identitiesMatch:true,states:actual.states,duplicates:actual.duplicates,remaining:actual.remaining,
    native:pool.official,health:pool.health,views:actual.views,quotaMatches:agrees,monitorVersion:actual.version}));
} finally { c.close(); }

function inspect() {
  const d=document.getElementById('cx-monitor-panel')?.contentDocument;
  const root=d?.querySelector('#app-root .cockpit-multi-box');
  if (!root) return null;
  const api=root.querySelector(':scope > .cx-api');
  const names=selector=>Array.from(root.querySelectorAll(selector+' .cockpit-multi-email'),n=>n.title);
  const top=names(':scope > .cockpit-multi-list');
  const detail=names('.cx-api-children');
  const all=[...top,...detail];
  const values=Array.from(api?.querySelectorAll('.cx-api-value')||[],n=>parseFloat(n.textContent));
  const colors=Array.from(root.querySelectorAll('.cx-api-children .cockpit-multi-account'),row=>({
    tone:row.querySelector('.cx-member-status')?.dataset.tone,
    '5h':row.querySelector('[data-win-kind="5h"] .progress-fill')?.dataset.cxQuota,
    weekly:row.querySelector('[data-win-kind="weekly"] .progress-fill')?.dataset.cxQuota
  }));
  return {top,detail,colors,version:window.__codexUsagePanelV2?.version,
    masked:d.getElementById('cx-mask')?.textContent==='显示邮箱',
    duplicates:all.length-new Set(all).size,mode:api?.dataset.mode||'direct',apiFirst:Boolean(api && root.firstElementChild===api),
    remaining:values,health:api?.querySelector('.cx-api-meta')?.textContent,
    states:root.querySelectorAll('.cx-api-children .cx-member-status:not([hidden])').length,views:d.querySelectorAll('.pill-tab').length};
}
