// Optional offline layout and behavior test. All fixtures are anonymous.
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {Monitor} from './monitor.mjs';
import {buildPanelScript} from './panel.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const out=process.env.MONITOR_QA || path.join(os.tmpdir(),'codex-usage-qa');
fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--no-first-run']});
try {
  const page=await browser.newPage({viewport:{width:1349,height:903},colorScheme:process.env.DARK?'dark':'light'});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error('pageerror',e.stack?.slice(0,480));});
  page.on('console',msg=>{if(msg.type()==='error'){errors.push(msg.text().slice(0,160));console.error('console',msg.text().slice(0,340));}});
  const now=Date.now();
  const thread='00000000-1111-2222-3333-444444444444';
  const titles=new Map([[thread,'用量与速度监控'],['second','组件布局测试']]);
  await page.route('**/*',route=>route.request().url()==='http://monitor.invalid/'?route.fulfill({
    contentType:'text/html',body:'<!doctype html><html style="color-scheme:'+(process.env.DARK?'dark':'light')+'"><body style="margin:0"><header class="shell-header-controls" style="height:46px;margin:36px 0 0 260px;display:flex;justify-content:space-between"><button>对话</button><button style="width:100px">工具</button></header><div aria-current="page" data-app-action-sidebar-thread-id="'+thread+'"></div><div data-codex-composer-root style="height:90px"></div></body></html>'
  }):route.abort());
  await page.goto('http://monitor.invalid/');
  const usage=Array.from({length:280},(_,i)=>({id:i%7?thread:'second',model:i%3?'gpt-6.3-astra':'gpt-5.4',
    project:i%7?'monitor':'charts',input:5000+2*i,cached:4000,output:i+105,ts:Math.floor((now-(280-i)*700000)/1000)}));
  const accounts=Array.from({length:6},(_,i)=>({id:'account'+i,alias:i+1,email:'工作账号 '+(i+1),isCurrent:false,subscriptionTier:'Plus',
    points:Array.from({length:48},(_,j)=>[now-(48-j)*600000,100-2*j,100-j]),
    quota:{status:'available',updatedAt:now,data:{hourly:{remainingPercent:[43,0,100,25,58,88][i],resetAt:now+3700000*(i+1)},
      weekly:{remainingPercent:91-i*10,resetAt:now+120000000}}}}));
  const live=usage.filter(r=>r.id===thread).map((r,i)=>({id:thread,model:r.model,at:r.ts*1000+5,
    input:r.input-r.cached,cached:r.cached,out:r.output,total:r.input+r.output,tps:26+i%11,duration:r.output/(26+i%11),turn:Math.floor(i/5)}));
  const tracker={calls:live,contextWindow:128000,running:true,lastEvent:now};
  const members=accounts.slice(0,5).map((a,i)=>({accountId:a.id,sourceAccountId:a.id,paused:i===3}));
  const serviceUsage=[{...usage.at(-1),ts:usage.at(-1).ts*1000+4,account:'account0',latency:14300,generation:13000,first:1300,cost:0.043}];
  const monitor=new Monitor({accounts,usage,serviceUsage,issue:'',members,boundId:'__api_service__',revision:1});
  const script=buildPanelScript();
  const poll=async()=>{
    const state=await page.evaluate(()=>window.__codexUsagePanelV2.poll());
    if (!state.batch.length) return;
    if(process.env.TRACE) console.log('batch',state.batch.map(r=>[r.kind,r.query,r.full,r.steps]));
    const results=state.batch.map(r=>[r.id,monitor.respond(r,state.id,titles,id=>id===thread?tracker:null,now)]);
    await page.evaluate(data=>window.__codexUsagePanelV2.deliver(data),results);
  };
  const pump=async(ms=480)=>{const until=Date.now()+ms;do{await poll();await page.waitForTimeout(55);}while(Date.now()<until);};
  assert.equal(await page.evaluate(script),'mounted');
  await pump(690);
  const frame=page.frameLocator('#cx-monitor-panel');
  const cap=page.locator('#cx-lite-statusline .wm-capsule-btn');
  const report=async(name)=>{
    const text=await frame.locator('body').innerText();
    if (process.env.TRACE) console.log(name,text.slice(0,600).replace(/\s+/g,' '));
    await page.locator('#cx-monitor-panel').screenshot({path:path.join(out,name+'.png'),animations:'disabled'});
    return text;
  };
  await page.locator('#cx-lite-statusline').screenshot({path:path.join(out,'capsule.png')});
  await cap.hover();
  await pump(650);
  await report('hover');
  const hoverApi=frame.locator('#cx-hover .cx-api-toggle').first();
  assert.equal(await hoverApi.getAttribute('aria-expanded'),'false');
  assert.equal(await frame.locator('#cx-hover .cockpit-multi-account:visible').count(),1);
  await hoverApi.click();
  await pump(360);
  assert.equal(await frame.locator('#cx-hover .cx-api-children .cockpit-multi-account:visible').count(),5);
  await report('hover-expanded');
  await cap.click();
  await pump(660);
  const overview=await report('overview');
  assert.match(overview,/API 额度池/);
  assert.match(overview,/本次估算费用/);
  const top=frame.locator('#app-root .cockpit-multi-box:visible').first();
  assert.equal(await top.locator(':scope > :first-child').getAttribute('data-mode'),'api');
  assert.equal(await top.locator('.cockpit-multi-account:visible').count(),1);
  await top.locator('.cx-api-toggle').click();
  await pump(300);
  assert.equal(await top.locator('.cx-api-children .cockpit-multi-account:visible').count(),5);
  assert.match(await top.innerText(),/已暂停/);
  assert.match(await top.innerText(),/本会话最近/);
  await report('expanded');
  monitor.source.native={labels:['PLUS','5','5h','43%','周','332%'],health:{available:2,total:5,cooling:3}};
  monitor.source.revision++;
  await frame.locator('button[aria-label="刷新数据"]').first().click();
  await pump(800);
  assert.match(await top.innerText(),/332%/);
  assert.match(await top.innerText(),/冷却 3/);
  assert.equal(await top.locator('.cx-api-toggle').getAttribute('aria-expanded'),'true');
  await top.locator('.cx-api-toggle').click();
  const nav=await frame.locator('button:visible').evaluateAll(list=>list.slice(0,16).map(b=>[b.className,b.innerText,b.getAttribute('aria-label')]));
  assert.ok(nav.some(([,label])=>label==='控制中心'));
  for (const [num,name] of [[2,'consumption'],[3,'steps'],[4,'settings']]) {
    await frame.locator('.app-shell').press(String(num));
    await pump(580);
    await report(name);
    if (name==='consumption') {
      await frame.getByText('7天',{exact:true}).first().click();
      await pump(540);
      assert.match(await frame.locator('body').innerText(),/280 次/);
    }
    if (name==='settings') {
      await frame.getByText('结构',{exact:true}).first().click();
      await pump(440);
      const structure=await report('structure');
      assert.doesNotMatch(structure,/当前为仅侧边栏模式/);
    }
  }
  await frame.locator('#cx-accounts').click();
  await pump(720);
  await report('accounts');
  const accountRoot=frame.locator('.settings-account-root');
  assert.equal(await accountRoot.locator('.cx-api-toggle').getAttribute('aria-expanded'),'false');
  await accountRoot.locator('.cx-api-toggle').click();
  await pump(300);
  assert.equal(await accountRoot.locator('.cx-api-children .account-card-email').count(),5);
  await frame.locator('#cx-mask').click();
  await pump(850);
  assert.doesNotMatch(await accountRoot.innerText(),/工作账号/);
  await frame.locator('#cx-mask').click();
  await pump(750);
  monitor.source.boundId='account2';
  monitor.source.revision++;
  await frame.locator('.pill-tab').first().click();
  await pump(2350);
  assert.equal(await top.locator('.cockpit-multi-account:visible').count(),6);
  assert.match(await top.locator('.cockpit-multi-account').first().innerText(),/工作账号 3/);
  assert.equal(await top.locator(':scope > :last-child').getAttribute('data-mode'),'direct');
  await report('direct');
  monitor.source.boundId='__api_service__';
  monitor.source.members=[];
  monitor.source.revision++;
  await frame.locator('button[aria-label="刷新数据"]').first().click();
  await pump(660);
  assert.match(await top.innerText(),/尚未绑定账号/);
  assert.equal(await top.locator('.cockpit-multi-account:visible').count(),6);
  await page.setViewportSize({width:720,height:650});
  await pump(270);
  const box=await page.locator('#cx-monitor-panel').boundingBox();
  assert.ok(box && box.x>=0 && box.x+box.width<=720 && box.y+box.height<=650);
  await frame.locator('#cx-close').click();
  await pump(250);
  assert.equal(await page.locator('#cx-monitor-panel').isVisible(),false);
  assert.deepEqual(errors,[]);
  console.log('UI artifacts:',out);
} catch(e) {
  console.error(String(e.stack||e).slice(0,1000));process.exitCode=1;
} finally {
  await browser.close();
}
