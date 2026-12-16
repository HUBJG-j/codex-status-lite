// Optional offline layout and behavior test. All fixtures are anonymous.
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {Monitor} from './monitor.mjs';
import {buildPanelScript} from './panel.mjs';
import {startStandalone} from './standalone.mjs';
import {DesktopLink} from './desktop.mjs';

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
    quota:{status:'available',updatedAt:now,data:{hourly:{remainingPercent:[12,0,100,25,58,88][i],resetAt:now+3700000*(i+1)},
      weekly:{remainingPercent:91-i*10,resetAt:now+120000000}}}}));
  accounts[2].quota.data.weekly.remainingPercent=18;
  accounts[4].quota.data.weekly.remainingPercent=5;
  // An exhausted account with an earlier reset is intentionally listed last.
  accounts[4].quota.data.hourly={remainingPercent:0,resetAt:now+900000};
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
  const quotaColors=async scope=>{
    const colors=await scope.evaluate(root=>{
      const style=(node,key)=>node?getComputedStyle(node)[key]:null;
      const read=tone=>{
        const tag=root.querySelector('.cx-member-status[data-tone="'+tone+'"]');
        const fill=root.querySelector('.progress-fill[data-cx-quota="'+tone+'"]');
        const label=root.querySelector('.quota-win-pct[data-cx-quota="'+tone+'"],.settings-account-quota[data-cx-quota="'+tone+'"]');
        return {tag:style(tag,'color'),bar:style(fill,'backgroundColor'),value:style(label,'color')};
      };
      return {low:read('low'),empty:read('empty')};
    });
    for (const key of ['tag','bar','value']) {
      assert.ok(colors.low[key] && colors.empty[key],key+' missing '+JSON.stringify(colors));
      assert.notEqual(colors.low[key],colors.empty[key],key+' must distinguish low from empty');
    }
    assert.equal(colors.low.tag,colors.low.value);
    assert.equal(colors.empty.tag,colors.empty.value);
    return colors;
  };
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
  const labels=scope=>scope.locator('.cx-api-children .cockpit-multi-email').allTextContents();
  const ids=(...numbers)=>numbers.map(n=>'工作账号 '+n);
  assert.deepEqual(await labels(frame.locator('#cx-hover')),ids(1,3,5,2,4));
  const hoverColors=await quotaColors(frame.locator('#cx-hover .cx-api-children').first());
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
  assert.deepEqual(await labels(top),ids(1,3,5,2,4));
  assert.match(await top.locator('.cx-api-children .cx-member-status').nth(2).getAttribute('title'),/预计恢复/);
  assert.deepEqual(await quotaColors(top.locator('.cx-api-children')),hoverColors);
  assert.match(await top.innerText(),/5h 额度偏低/);
  assert.match(await top.innerText(),/周额度偏低/);
  assert.match(await top.innerText(),/5h 已用尽/);
  const mixed=top.locator('.cx-api-children .cockpit-multi-account').nth(2);
  assert.equal(await mixed.locator('[data-win-kind="5h"] .progress-fill').getAttribute('data-cx-quota'),'empty');
  assert.equal(await mixed.locator('[data-win-kind="weekly"] .progress-fill').getAttribute('data-cx-quota'),'low');
  assert.equal(await top.locator('.cx-api-cell').first().getAttribute('data-cx-quota'),'low');
  await report('expanded');
  // Exhaust the recent account, restore another and keep the submenu open.
  accounts[0].quota.data.hourly={remainingPercent:0,resetAt:now+7200000};
  accounts[0].quota.data.weekly={remainingPercent:0,resetAt:now+86400000};
  accounts[1].quota.data.hourly.remainingPercent=65;
  monitor.source.native={labels:['PLUS','5','5h','43%','周','332%'],health:{available:2,total:5,cooling:3}};
  monitor.source.revision++;
  await frame.locator('button[aria-label="刷新数据"]').first().click();
  await pump(800);
  assert.match(await top.innerText(),/332%/);
  assert.match(await top.innerText(),/冷却 3/);
  assert.deepEqual(await labels(top),ids(2,3,5,1,4));
  assert.equal(await top.locator('.cx-api-children .cx-member-status').nth(3).getAttribute('data-tone'),'empty');
  assert.equal(await top.locator('.cx-api-children .cx-member-status').first().getAttribute('data-tone'),'good');
  await report('reordered');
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
  assert.deepEqual(await accountRoot.locator('.cx-api-children .account-card-email').allTextContents(),ids(2,3,5,1,4));
  assert.deepEqual(await quotaColors(accountRoot.locator('.cx-api-children')),hoverColors);
  await report('account-colors');
  await frame.locator('#cx-mask').click();
  await pump(850);
  assert.doesNotMatch(await accountRoot.innerText(),/工作账号/);
  await frame.locator('#cx-mask').click();
  await pump(750);
  monitor.source.boundId='account2';
  monitor.source.switches={last:{kind:'direct',state:'refreshed',incoming:1,outgoing:1,targets:2,at:Date.now()}};
  monitor.source.revision++;
  await frame.locator('.pill-tab').first().click();
  await pump(2350);
  assert.equal(await top.locator('.cockpit-multi-account:visible').count(),6);
  assert.match(await top.locator('.cockpit-multi-account').first().innerText(),/工作账号 3/);
  assert.equal(await top.locator(':scope > :last-child').getAttribute('data-mode'),'direct');
  assert.match(await frame.locator('#cx-sync').innerText(),/切入、切出账号额度已更新/);
  await report('direct');
  delete monitor.source.switches;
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
  // Simulate an Electron update replacing the titlebar, then all known anchors.
  const anchor=()=>page.locator('#cx-lite-statusline').getAttribute('data-anchor');
  assert.equal(await anchor(),'titlebar');
  await page.evaluate(()=>{
    document.querySelector('header').remove();
    document.querySelector('[data-codex-composer-root]').style.marginTop='450px';
    window.dispatchEvent(new Event('resize'));
  });
  assert.equal(await anchor(),'composer');
  await page.evaluate(()=>{
    document.querySelector('[data-codex-composer-root]').remove();
    window.dispatchEvent(new Event('resize'));
  });
  assert.equal(await anchor(),'floating');
  await cap.click();
  await pump(450);
  assert.ok(await page.locator('#cx-monitor-panel').isVisible());
  assert.equal(await frame.locator('.pill-tab').count(),4);
  await report('floating');
  await frame.locator('#cx-close').click();
  // Test real document recreation and iframe deletion with production link logic.
  const link=new DesktopLink({version:41,discover:async()=>({}),script:()=>script,
    connect:()=>({
      ready:()=>true,close:()=>{},identify:async()=>true,
      poll:()=>page.evaluate(()=>window.__codexUsagePanelV2?.poll()),
      mount:async(code,stamp)=>{
        await page.evaluate(code);
        await page.evaluate(v=>window.__codexUsagePanelV2.version=v,stamp);
      }
    })});
  await page.evaluate(()=>document.querySelector('#cx-monitor-panel').remove());
  const recovered=await link.poll();
  assert.equal(recovered.intact,true);
  assert.equal(recovered.anchor,'floating');
  await page.reload();
  const recreated=await link.poll();
  assert.equal(recreated.intact,true);
  assert.equal(recreated.anchor,'titlebar');
  assert.equal(await page.locator('#cx-lite-statusline').count(),1);
  assert.equal(await page.locator('#cx-monitor-panel').count(),1);
  assert.equal(link.mounted,2);
  await page.close();
  // No Codex page or desktop connection is present for the independent view.
  monitor.source.updated=now;
  monitor.source.members=members;
  monitor.source.refresh=async()=>{};
  const fallback=await startStandalone({monitor,lookup:()=>null});
  try {
    const view=await browser.newPage({viewport:{width:990,height:900}});
    view.on('pageerror',e=>errors.push(e.message));
    view.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,150));});
    await view.goto(fallback.url);
    const inner=view.frameLocator('#cx-monitor-panel');
    const group=inner.locator('#app-root .cx-api-toggle:visible');
    await group.waitFor({timeout:7500});
    assert.equal(await inner.locator('.pill-tab').count(),4);
    await group.click();
    assert.equal(await inner.locator('#app-root .cx-api-children .cockpit-multi-account:visible').count(),5);
    assert.doesNotMatch(await inner.locator('body').innerText(),/工作账号|额度离线/);
    assert.match(await view.locator('.wm-ctx-pct').first().textContent(),/--/);
    await view.screenshot({path:path.join(out,'standalone.png')});
    assert.equal((await fetch(new URL('/',fallback.url))).status,404);
    assert.equal((await fetch(fallback.url+'usage',{method:'POST',body:'[]'})).status,404);
    await view.close();
  } finally {fallback.stop();}
  const idle=await startStandalone({monitor,idleMs:40});
  await new Promise(resolve=>setTimeout(resolve,160));
  assert.equal(idle.server.listening,false);
  assert.deepEqual(errors,[]);
  console.log('UI artifacts:',out);
} catch(e) {
  console.error(String(e.stack||e).slice(0,1000));process.exitCode=1;
} finally {
  await browser.close();
}
