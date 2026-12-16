// Headless regression using a minimal public-facing DOM shape or a local
// anonymized quota-only capture. It does not click an actual Cockpit control.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {bindComposerQuota} from './composer-quota.mjs';
import {quotaTone} from './pool.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE||'playwright-core');
const out=process.env.MONITOR_QA||path.join(os.tmpdir(),'composer-qa');
fs.mkdirSync(out,{recursive:true});
const row=(name,n,a,b)=>'<tr><td><span class="badge plus" title="'+name+'">PLUS</span></td><td>'+n+'</td>'+
  '<td><span class="quota-percent">'+a+'%</span></td><td><span class="quota-percent">'+b+'%</span></td></tr>';
const sample={html:'<section class="quota-block"><section class="platform-pool" data-pool="codex">'+
  '<button type="button" class="pool-head" aria-expanded="true">ChatGPT <span class="pool-health">可用 3/10 冷却 7</span></button>'+
  '<table class="plan-table"><thead><tr><th>套餐</th><th>账号</th><th>5h</th><th>周</th></tr></thead><tbody>'+
  row('chatgptplusplan',3,4,191)+row('plus',7,123,526)+'</tbody></table></section></section>',
  footer:'<button data-cockpit-quota-footer><span data-cockpit-metric-key="five-hour"><b data-cockpit-metric-value>75%</b></span>'+
    '<span data-cockpit-metric-key="weekly"><b data-cockpit-metric-value>707%</b></span></button>',css:''};
const fixture=process.env.COMPOSER_FIXTURE?JSON.parse(fs.readFileSync(process.env.COMPOSER_FIXTURE,'utf8')):sample;
const browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking']});
try {
  const page=await browser.newPage({viewport:{width:900,height:520},colorScheme:process.env.DARK?'dark':'light'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.name));
  await page.route('**/*',r=>r.abort());
  const style='html{color-scheme:'+(process.env.DARK?'dark':'light')+'}body{font:14px system-ui}'+
    '#cockpit-quota-details{display:block!important;position:relative!important;inset:auto!important;max-width:100%!important;width:660px!important;max-height:none!important;min-height:0!important;height:auto!important;margin:20px auto!important;padding:16px 18px!important}'+
    '[data-cockpit-quota-footer]{left:50%;bottom:8px}';
  await page.setContent('<!doctype html><html><head><style>'+fixture.css+style+'</style></head><body>'+
    fixture.footer+'<section id="cockpit-quota-details" data-cockpit-quota-details><div id="body">'+fixture.html+
    '</div><button id="test-control" hidden>untouched</button></section></body></html>');
  const dialog=page.locator('#cockpit-quota-details');
  const cap=async name=>dialog.screenshot({path:path.join(out,name+'.png'),animations:'disabled'});
  const read=()=>page.evaluate(()=>({
    rows:Array.from(document.querySelectorAll('.platform-pool[data-pool=codex] tbody tr'),r=>
      [r.cells[0].textContent,r.cells[1].textContent,...Array.from(r.querySelectorAll('.quota-percent'),n=>n.textContent)]),
    tones:Array.from(document.querySelectorAll('table[data-cx-plan-summary] .quota-percent'),n=>n.dataset.cxBalance),
    stats:document.querySelector('.pool-health').textContent,
    footer:Array.from(document.querySelectorAll('[data-cockpit-quota-footer] [data-cx-balance]'),n=>n.dataset.cxBalance)
  }));
  const baseline=await read();
  assert.equal(baseline.rows.length,2);
  await cap('before');
  await page.evaluate('window.bindQuota=('+bindComposerQuota.toString()+')(document,('+quotaTone.toString()+'))');
  const active={active:true,known:true,count:10,groups:[{plan:'PLUS',count:10,hourly:75,weekly:707}],
    health:{total:10,available:1,cooling:9}};
  const update=async state=>page.evaluate(data=>window.bindQuota.update(data),state);
  await update(active);
  let state=await read();
  assert.deepEqual(state.rows,[['PLUS','10','75%','707%']]);
  assert.match(state.stats,/可用 1\/10/);
  assert.match(state.stats,/冷却 9/);
  assert.deepEqual(state.tones,['low','good']);
  assert.deepEqual(state.footer,['low','good']);
  await cap('after');
  await page.evaluate(()=>{
    const values=document.querySelectorAll('[data-cockpit-quota-footer] [data-cockpit-metric-value]');
    values[0].textContent='0%';values[1].textContent='279%';
  });
  state=await read();
  assert.deepEqual(state.rows,[['PLUS','10','0%','279%']]);
  assert.deepEqual(state.tones,['empty','low']);
  await page.setViewportSize({width:410,height:600});
  await cap('narrow');
  await page.evaluate(html=>{document.getElementById('body').innerHTML=html;},fixture.html);
  assert.equal((await read()).rows.length,1);
  await page.evaluate(()=>document.querySelector('.pool-head').setAttribute('aria-expanded','false'));
  assert.equal(await dialog.locator('[data-cx-plan-summary]').count(),0);
  await page.evaluate(()=>document.querySelector('.pool-head').setAttribute('aria-expanded','true'));
  assert.equal(await dialog.locator('[data-cx-plan-summary]').count(),1);
  // A new native dialog may be created each time the composer menu is opened.
  await page.evaluate(html=>{
    const prev=document.getElementById('cockpit-quota-details');
    const next=prev.cloneNode(false);
    next.innerHTML='<div id="body">'+html+'</div><button id="test-control" hidden>untouched</button>';
    prev.replaceWith(next);
  },fixture.html);
  assert.equal((await read()).rows.length,1);
  await page.evaluate(()=>document.querySelector('.pool-health').textContent='old');
  assert.match((await read()).stats,/可用 1\/10/);
  await update({...active,stale:true});
  assert.deepEqual((await read()).rows,baseline.rows);
  await update({...active,active:false});
  assert.deepEqual((await read()).rows,baseline.rows);
  await update({...active,count:2,groups:[{plan:'PLUS',count:2,hourly:190,weekly:150}]});
  assert.deepEqual((await read()).rows,baseline.rows);
  await page.evaluate(()=>{
    document.querySelector('.badge').textContent='PRO';
    const other=document.querySelector('.platform-pool').cloneNode(true);
    other.dataset.pool='other';
    document.getElementById('body').append(other);
  });
  await update({...active,groups:[{plan:'PRO',count:3,hourly:19,weekly:185},{plan:'PLUS',count:7,hourly:43,weekly:511}]});
  assert.deepEqual((await read()).rows,[['PRO','3','19%','185%'],['PLUS','7','43%','511%']]);
  assert.equal(await dialog.locator('[data-pool=other] [data-cx-plan-summary]').count(),0);
  await page.evaluate(()=>window.bindQuota.dispose());
  assert.equal(await dialog.locator('[data-cx-plan-summary]').count(),0);
  assert.equal(await page.locator('[data-cx-balance]').count(),0);
  assert.equal(await page.locator('[data-cx-composer-style]').count(),0);
  assert.equal(await dialog.locator('#test-control').count(),1);
  assert.deepEqual(errors,[]);
  console.log('OK: duplicate alias, live amount and health, colors, re-render, collapse, multiple plans, stale mode, cleanup');
} finally {await browser.close();}
