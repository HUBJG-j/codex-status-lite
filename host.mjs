// Browser-side mount. UI lives in a dedicated document, capsule in a shadow root.
// The transport only accepts typed requests for the visible local monitor.
export function mountMonitor(runUI,connect,css,defaults,displayKeys,arrange,quotaTone,bindComposerQuota) {
  'use strict';
  const key='__codexUsagePanelV2';
  const createdAt=Date.now();
  const standalone=document.documentElement.dataset.monitorStandalone==='true';
  try { window[key]?.dispose?.(); } catch {}
  const controller=new AbortController();
  let composerQuota;
  const on=(el,event,fn,opts={})=>el.addEventListener(event,fn,{...opts,signal:controller.signal});
  const host=document.createElement('div');
  host.className='wm-capsule-host';
  host.id='cx-lite-statusline';
  host.dataset.dock='fixed';
  host.dataset.layout='wide';
  host.style.cssText='position:fixed;z-index:2147482900;visibility:hidden;white-space:nowrap;-webkit-app-region:no-drag;';
  const shadow=host.attachShadow({mode:'open'});
  const styles=document.createElement('style');
  styles.textContent=css;
  shadow.append(styles);
  document.getElementById('cx-monitor-panel')?.remove();
  const frame=document.createElement('iframe');
  frame.id='cx-monitor-panel';
  frame.title='用量与速度监控';
  frame.style.cssText='display:none;position:fixed;z-index:2147483002;box-sizing:border-box;border:1px solid #8883;border-radius:14px;box-shadow:0 10px 44px #0002,0 2px 8px #0001;opacity:1;-webkit-app-region:no-drag;color-scheme:inherit';
  document.body.append(frame);
  const w=frame.contentWindow,d=frame.contentDocument;
  const meta=d.createElement('meta');
  meta.httpEquiv='Content-Security-Policy';
  meta.content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; base-uri 'none'; form-action 'none'";
  d.head.append(meta);
  const sheet=d.createElement('style');
  sheet.textContent=css.replace('html[data-host-theme-fallback="dark"]','html[data-cx-theme="dark"]')+
    '.quota-rate-help-btn{display:none!important}'+
    '\n#app-root .app-shell{height:calc(100dvh - 29px);max-height:calc(100dvh - 29px)}'+
    '#cx-hover{position:relative;inset:0;width:100%;max-height:100dvh;overflow:auto;border-radius:0;box-shadow:none;scrollbar-width:thin}'+
    '#cx-hover .wm-hover-widgets{flex-shrink:0}'+
    '#cx-footer{font:11px/1.3 var(--font-sans);display:flex;align-items:center;gap:8px;color:var(--text-secondary);padding:0 14px;height:29px;background:var(--modern-canvas-bg);border-top:1px solid color-mix(in srgb,currentColor 12%,transparent)}'+
    '#cx-footer button{background:transparent;border:0;color:inherit;padding:0 2px;cursor:pointer;font-size:11px;white-space:nowrap}'+
    '#cx-footer button:hover{color:var(--text-primary);text-decoration:underline}'+
    '#cx-footer span{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}'+
    '#cx-footer[hidden],#app-root[hidden],#cx-hover[hidden]{display:none!important}';
  d.head.append(sheet);
  d.documentElement.lang='zh-CN';
  const make=(tag,id,parent=d.body)=>{
    const node=d.createElement(tag);
    node.id=id;
    parent.append(node);
    return node;
  };
  const app=make('div','app-root'),hover=make('div','cx-hover'),foot=make('div','cx-footer');
  hover.className='wm-hover-tip is-interactive';
  const widgets=make('div','cx-widgets',hover);
  widgets.className='wm-hover-widgets';
  const accounts=make('button','cx-accounts',foot),status=make('span','cx-sync',foot);
  const privacy=make('button','cx-mask',foot),close=make('button','cx-close',foot);
  accounts.textContent='Cockpit';
  accounts.title='查看所有账号与额度趋势';
  close.textContent='关闭';
  close.title='关闭面板 (Esc)';
  const prefsKey='codex.usage-monitor.v2.display';
  let prefs={};
  const pick=patch=>Object.fromEntries(displayKeys.filter(k=>Object.hasOwn(patch,k)).map(k=>[k,patch[k]]));
  try { prefs=JSON.parse(localStorage.getItem(prefsKey)||'{}')||{}; } catch {}
  let masked=prefs.masked===undefined?standalone:Boolean(prefs.masked);
  let settings={...defaults,...pick(prefs),windowMountMode:'sidebar',pluginUpdateMode:'off',
    riskyFeaturesEnabled:false,developerModeEnabled:false,accountSwitchRiskAccepted:false,
    enableWindowOverlay:false,showStepSafetyReview:false};
  const save=()=>{try{ localStorage.setItem(prefsKey,JSON.stringify({...pick(settings),masked})); } catch{}};
  let alive=true,mode='closed',timer,leaveTimer,periodic,lastPoll=0,lastId='',sequence=0,appEvents;
  let waiting=[],pending=new Map(),epoch=0;
  const getActive=()=>{
    const item=document.querySelector('[aria-current="page"][data-app-action-sidebar-thread-id],[aria-current="page"][data-sidebar-archive-thread-id]')||
      document.querySelector('[data-app-action-sidebar-thread-selected="true"][data-app-action-sidebar-thread-id],[aria-current="page"][data-thread-id],a[aria-current="page"][href*="/thread/"]');
    const uuid=/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i;
    const id=[item?.getAttribute('data-sidebar-archive-thread-id'),item?.getAttribute('data-app-action-sidebar-thread-id'),item?.getAttribute('data-thread-id'),item?.getAttribute('href'),location.pathname]
      .map(value=>value?.match(uuid)?.[0]).find(Boolean)||'';
    return {id,title:String(item?.getAttribute('data-app-action-sidebar-thread-title')||document.title).slice(0,300)};
  };
  function layout() {
    if (!alive) return;
    const header=[...document.querySelectorAll('header.shell-header-controls,[data-codex-titlebar],[data-testid="thread-header"],[data-app-shell-header]')]
      .find(el=>el.clientWidth>130 && el.clientHeight>0 && el.clientHeight<120);
    const bounds=header?.getBoundingClientRect();
    const composer=[...document.querySelectorAll('[data-codex-composer-root],[data-testid="composer-root"],[data-composer-placement],[role="textbox"][contenteditable="true"]')]
      .find(el=>el.clientWidth>100 && el.clientHeight>0 && el.getBoundingClientRect().top>65);
    // Called only after the desktop host has been identified. A new layout can
    // remove both known anchors; retain a compact corner entry.
    host.dataset.anchor=bounds?.width?'titlebar':composer?'composer':'floating';
    let right=16,top=9;
    host.dataset.layout='wide';
    const width=host.offsetWidth||220;
    if (bounds?.width) {
      let end=bounds.right-10,start=bounds.left+12;
      for (const button of header.querySelectorAll('button,[role=button],a')) {
        const rect=button.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        if (rect.left>bounds.left+bounds.width/2) end=Math.min(end,rect.left-9);
        else start=Math.max(start,rect.right+8);
      }
      top=bounds.top+(bounds.height-28)/2;
      right=Math.max(10,innerWidth-end);
      if (end-start<width) host.dataset.layout=end-start<155?'ring-only':'minimal';
      if (end-start<50) {top=Math.max(3,bounds.top-32);right=Math.max(160,right);}
    } else if (composer) {
      const rect=composer.getBoundingClientRect();
      top=Math.max(2,rect.top-32);
      right=Math.max(10,innerWidth-rect.right);
    } else {
      top=Math.max(8,innerHeight-48);
      right=16;
      host.dataset.layout=innerWidth<450?'minimal':'wide';
      host.style.setProperty('background','Canvas');
      host.style.setProperty('box-shadow','0 1px 10px #0002');
      host.style.borderRadius='9px';
    }
    if (host.dataset.anchor!=='floating') {
      host.style.removeProperty('background');
      host.style.removeProperty('box-shadow');
    }
    top=Math.max(2,Math.min(top,innerHeight-32));
    right=Math.min(right,Math.max(8,innerWidth-host.offsetWidth-6));
    host.style.top=Math.round(top)+'px';
    host.style.right=Math.round(right)+'px';
    host.style.visibility='visible';
    const scheme=getComputedStyle(document.documentElement).colorScheme;
    const dark=scheme==='dark' || (!['dark','light'].includes(scheme) && matchMedia('(prefers-color-scheme:dark)').matches);
    const color=dark?'dark':'light';
    if (d.documentElement.dataset.cxTheme!==color) {
      d.documentElement.dataset.cxTheme=color;
      host.dataset.colorScheme=color;
      d.documentElement.dataset.colorScheme=color;
    }
    host.style.setProperty('--text-secondary',dark?'#c4c4c8':'#55575c');
    host.style.setProperty('--text-primary',dark?'#f5f5f6':'#222326');
    if (mode==='closed') return;
    if (standalone) {
      const width=Math.min(innerWidth-16,Math.max(580,Number(settings.popoverWidth)||760));
      frame.style.width=width+'px';
      frame.style.height=Math.max(155,innerHeight-72)+'px';
      frame.style.top='56px';
      frame.style.right=(innerWidth-width)/2+'px';
      frame.style.bottom='auto';
      frame.style.colorScheme=color;
      return;
    }
    const hoverMode=mode!=='panel';
    const wide=mode==='multi'?400:hoverMode?522:(Number(settings.popoverWidth)||580);
    const panelWidth=Math.min(innerWidth-16,Math.max(320,wide));
    const anchor=host.getBoundingClientRect();
    const above=anchor.top>innerHeight*0.5;
    const maxHeight=Math.max(80,(above?anchor.top:innerHeight-anchor.bottom)-16);
    frame.style.width=panelWidth+'px';
    frame.style.right=Math.max(8,Math.min(innerWidth-panelWidth-8,right))+'px';
    frame.style.height=Math.min(maxHeight,hoverMode?Math.max(120,hover.scrollHeight+2):820)+'px';
    frame.style.top=above?'auto':Math.max(0,anchor.bottom+5)+'px';
    frame.style.bottom=above?(innerHeight-anchor.top+5)+'px':'auto';
    frame.style.colorScheme=getComputedStyle(document.documentElement).colorScheme;
  }
  function hide() {
    clearTimeout(timer);
    clearTimeout(leaveTimer);
    mode='closed';
    frame.style.display='none';
    appEvents?.paint();
  }
  function show(next='panel',tab='') {
    clearTimeout(timer);
    clearTimeout(leaveTimer);
    mode=next;
    app.hidden=foot.hidden=mode!=='panel';
    hover.hidden=mode==='panel';
    frame.style.display='block';
    if (tab) appEvents?.tab(tab);
    appEvents?.paint();
    layout();
    appEvents?.fetch();
    requestAnimationFrame(layout);
  }
  const queue=(kind,query='')=>new Promise((resolve,reject)=>{
    if (!alive) return reject(new Error('Monitor disposed'));
    const id=++sequence;
    const timeout=setTimeout(()=>{pending.delete(id);reject(new Error('Cockpit data timeout'));},24000);
    pending.set(id,{resolve,reject,timeout,epoch});
    waiting.push({id,kind,query,masked,open:mode!=='closed',full:mode==='panel',steps:appEvents?.view()==='steps'});
  });
  let manualRefresh=false;
  on(d,'click',e=>{if (e.target.closest?.('[aria-label="刷新 Cockpit Tools 多账号额度"]') && e.isTrusted) manualRefresh=true;},{capture:true});
  const bridge={
    arrange:(...args)=>arrange(...args,quotaTone),
    markQuota(remaining,...nodes) {
      const tone=quotaTone(remaining);
      for (const node of nodes) {
        if (node && node.dataset.cxQuota!==tone) node.dataset.cxQuota=tone;
      }
    },
    get settings(){return settings;},get mode(){return mode;},
    async api(route,{body}={}) {
      const [path,query]=route.split('?');
      if (path==='/api/telemetry') {
        const data=await queue('telemetry',query);
        data.settings={...settings};
        if (data.info) {
          const info=data.info;
          composerQuota?.update(data.apiPool);
          const time=ms=>ms?new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
          accounts.textContent='Cockpit · '+info.count+' 账号';
          const times='额度 '+time(info.quotaAt)+'  ·  用量 '+time(info.historyAt);
          const recent=info.switchRefresh;
          const scope=recent?.incoming && recent.outgoing?'切入、切出':recent?.outgoing?'切出':'切入';
          const switchMessage=recent && Date.now()-recent.at<30000 ? ({
            refreshed:scope+'账号额度已更新', 'fresh-cache':scope+'账号额度已是最新',
            refreshing:'正在检查'+scope+'账号额度', failed:'切换刷新未全部成功 · 暂用缓存',
            coalesced:'已合并重复的额度查询',superseded:'账号已再次变化'
          })[recent.state] : '';
          status.textContent=info.issue||switchMessage||times;
          status.style.color=info.issue||(switchMessage&&recent?.state==='failed')?'#c47719':'';
          host.dataset.source=info.issue?'degraded':'ok';
          host.title=info.issue||'用量与速度监控';
          status.title=(standalone?'独立模式 · 默认显示 Cockpit 最近记录的会话。\n':'')+(info.issue?info.issue+' · 最近成功 '+time(info.lastSuccess)+'\n':'')+times+'\nCockpit 会话索引 '+time(info.indexAt)+'；同时合并 API 服务请求并去重。\n速度为输出量 ÷ 耗时，首响应与估算费用来自 Cockpit，不是订阅账单。缺失显示 —。';
          if (data.activeConversation) {
            const active=data.activeConversation;
            if (active.agents?.[0]) active.agents[0].recentSteps=active.recentSteps;
            if (active.aggregated) active.aggregated.recentSteps=active.recentSteps;
          }
        }
        return data;
      }
      if (path==='/api/accounts') {
        const params=new URLSearchParams();
        if (manualRefresh) params.set('force','1');
        manualRefresh=false;
        const selected=appEvents?.selected();
        if (selected) params.set('conversationId',selected);
        return queue('accounts',params.toString());
      }
      if (path==='/api/settings' || path==='/api/settings/reset') {
        settings={...settings,...(path.endsWith('/reset')?defaults:pick(body||{}))};
        save();layout();
        return {ok:true,settings:{...settings}};
      }
      if (path==='/api/host-i18n' || path==='/api/sessions/list') return {supported:false,items:[],sessions:[]};
      throw new Error('此操作不适用于 Codex 只读监控');
    },
    setup(api) {
      appEvents=connect({api,bridge,d,host,shadow,widgets,on,layout,show,hide,armHover,leave,cancelLeave});
    }
  };
  function armHover(which='hover') {
    clearTimeout(leaveTimer);
    if (mode==='panel' || (which==='hover' && settings.capsuleHoverMode==='off')) return;
    clearTimeout(timer);
    timer=setTimeout(()=>show(which),200);
  }
  function cancelLeave(){ clearTimeout(leaveTimer); }
  function leave() {
    clearTimeout(timer);
    if (mode==='hover' || mode==='multi') leaveTimer=setTimeout(()=>{if(mode!=='panel')hide();},230);
  }
  function maskLabel() {privacy.textContent=masked?'显示邮箱':'隐藏邮箱';}
  maskLabel();
  on(privacy,'click',()=>{
    masked=!masked;save();maskLabel();epoch++;
    appEvents?.fetch(true);
    appEvents?.accounts();
  });
  on(accounts,'click',()=>show('panel','account'));
  on(close,'click',hide);
  on(frame,'mouseenter',()=>{if (mode==='hover' && settings.hoverInteractive===false) hide(); else cancelLeave();});
  on(frame,'mouseleave',leave);
  on(window,'resize',layout);
  on(document,'pointerdown',e=>{if(!standalone && !e.composedPath().includes(host)&&e.target!==frame) hide();},{capture:true});
  const escape=e=>{if(e.key==='Escape' && mode!=='closed' && !e.defaultPrevented){hide();e.preventDefault();e.stopPropagation();}};
  on(document,'keydown',escape);
  on(d,'keydown',escape);
  on(d,'click',e=>{if(e.target.closest?.('a[href]') && !e.target.closest('a[download]')) e.preventDefault();}, {capture:true});
  const observer=new w.ResizeObserver(()=>{if(mode==='hover' || mode==='multi') layout();});
  observer.observe(widgets);
  function dispose() {
    alive=false;
    controller.abort();
    composerQuota?.dispose();
    observer.disconnect();
    clearInterval(periodic);
    clearTimeout(timer);clearTimeout(leaveTimer);
    for (const item of pending.values()) clearTimeout(item.timeout);
    pending.clear();
    try { appEvents?.dispose(); } catch {}
    host.remove();frame.remove();
    if (window[key]?.dispose===dispose) delete window[key];
  }
  window[key]={
    dispose,
    open:()=>show('panel'),
    poll() {
      lastPoll=Date.now();
      if (!host.isConnected || !frame.isConnected || frame.contentDocument!==d ||
          !d.getElementById('app-root') || !shadow.querySelector('.wm-capsule-btn') ||
          (Date.now()-createdAt>3500 && !d.querySelector('#app-root .app-shell'))) return {intact:false};
      const active=getActive();
      if (active.id!==lastId) {
        if (lastId) appEvents?.follow();
        lastId=active.id;
      }
      const batch=waiting.splice(0,20);
      return {...active,batch,mode,version:window[key]?.version,intact:true,anchor:host.dataset.anchor};
    },
    deliver(batch) {
      for (const [id,data] of batch) {
        const item=pending.get(id);
        if (!item) continue;
        pending.delete(id);
        clearTimeout(item.timeout);
        if (item.epoch!==epoch || !data) item.reject(new DOMException('Stale monitor data','AbortError'));
        else item.resolve(data);
      }
    }
  };
  try {
    runUI(w,d,bridge);
    if (!appEvents) throw new Error('Panel initialization failed');
    document.getElementById('cx-lite-statusline')?.remove();
    document.body.append(host);
    if (!standalone) composerQuota=bindComposerQuota(document,quotaTone);
    layout();
    lastPoll=Date.now();
    appEvents.fetch();
    let count=0;
    periodic=setInterval(()=>{
      if (!alive) return;
      if (!host.isConnected || !frame.isConnected || frame.contentDocument!==d || Date.now()-lastPoll>60000) {dispose();return;}
      layout();
      if (!pending.size && ++count%2===0) appEvents.fetch();
    },1000);
    return 'mounted';
  } catch(error) {
    dispose();
    throw error;
  }
}

export function connectWidgets({api,bridge,d,host,shadow,widgets,on,layout,show,hide,armHover,leave,cancelLeave}) {
  const {uiStore,telemetryStore}=api;
  api.setI18nLanguage(bridge.settings.language);
  let instance=null,disposed=false;
  const root=d.getElementById('app-root');
  api.bootstrapApp(root).then(value=>{if (disposed) value?.dispose(); else instance=value;});
  const slots=['tps','ttft','context','none','none'].map((key,i)=>api.createCapsuleSlotNode(i,key));
  const separators=[];
  const pill=d.createElement('button'),multi=d.createElement('button');
  pill.type=multi.type='button';
  pill.className='wm-capsule-btn';
  pill.setAttribute('aria-label','用量与速度监控');
  multi.className='wm-multi-btn';
  multi.setAttribute('aria-label','运行中的会话');
  const dot=d.createElement('span'),label=d.createElement('span');
  dot.className='wm-multi-dot';label.className='wm-multi-label';
  multi.append(dot,label);
  slots.forEach((s,i)=>{
    if (i) {
      const sep=d.createElement('span');
      sep.className='wm-sep';
      separators.push(sep);
      pill.append(sep);
    }
    pill.append(s.el);
  });
  shadow.append(multi,pill);
  const hoverHost=api.createDynamicWidgetHost({
    containerEl:widgets,mode:'hover',hoverInteractive:true,isVisibleFn:()=>bridge.mode==='hover',
    initialModuleKeys:api.normalizeHoverModules(bridge.settings.hoverModules),
    getCtxAgentId:()=> 'main',setCtxAgentId:()=>{},onLayoutChange:()=>requestAnimationFrame(layout)
  });
  const sessions=d.createElement('div');
  sessions.className='wm-multi-body';
  sessions.hidden=true;
  const runningTitle=d.createElement('strong');
  runningTitle.className='panel-title';
  const activity=api.LiveActivityWidget({
    defaultExpandRunningSubs:true,showSessionExtras:true,isVisibleFn:()=>bridge.mode==='multi',
    onSelectSession:id=>{show('panel','overview');void api.selectConversation(id);},
    onLayoutChange:()=>requestAnimationFrame(layout)
  });
  sessions.append(runningTitle,activity.el);
  widgets.after(sessions);
  let hovered='';
  let accountRev=0;
  function paint() {
    if (disposed) return;
    const data=telemetryStore.getState().telemetry;
    const settings=bridge.settings;
    const open=bridge.mode==='panel';
    pill.classList.toggle('is-open',open);
    pill.setAttribute('aria-expanded',String(open));
    pill.dataset.hoverActive=bridge.mode==='hover'?'1':'0';
    if (!data) return;
    const ctx=api.buildCapsuleSlotContext(data);
    const keys=api.normalizeTopbarCapsuleSlots(settings.topbarCapsuleSlots);
    api.syncCapsuleSlotNodes(slots,separators,keys,ctx);
    const m=api.resolveMultiSessionCapsuleState(data);
    label.textContent=m.multiBtnText;
    multi.hidden=settings.topbarMultiSessionMode==='hide' || (settings.topbarMultiSessionMode==='running_only' && !m.runningCount);
    multi.classList.toggle('is-running',m.runningCount>0);
    multi.classList.toggle('is-dot-only',m.multiStyle==='dot_only');
    multi.classList.toggle('is-compact-count',m.multiStyle==='compact_count');
    pill.classList.toggle('is-running',ctx.isRunning);
    const showMulti=bridge.mode==='multi';
    sessions.hidden=!showMulti;
    widgets.hidden=showMulti;
    if (showMulti) {
      runningTitle.textContent=m.runningCount?'运行中的会话 · '+m.runningCount:'暂无运行中的会话';
      activity.refs.update({items:m.rawRunningList,settings});
    } else activity.refs.pauseTicker();
    if (bridge.mode==='hover') {
      let keys=api.normalizeHoverModules(settings.hoverModules);
      let model=data;
      if (settings.capsuleHoverMode==='slot' && hovered) {
        keys=[hovered==='context'?'context':hovered.startsWith('quota')?'quotas':'metrics'];
        if (keys[0]==='metrics') model={...data,settings:{...data.settings,hoverSyncOverviewMetrics:false,hoverMetrics:[hovered],hoverMetricRows:1}};
      }
      hoverHost.update({moduleKeys:keys,data:model,minuteTick:Math.floor(Date.now()/30000)});
      hoverHost.resumeTickers();
    } else hoverHost.pauseTickers();
  }
  const fetch=(force=false)=>{if (!disposed) void api.fetchTelemetry({force}).catch(()=>{});};
  function accounts(){d.querySelector('[aria-label="刷新 Cockpit Tools 多账号额度"]')?.click();}
  function syncAccountTab() {
    const ui=uiStore.getState();
    const data=telemetryStore.getState().telemetry;
    const rev=data?[data.info?.revision,data.activeConversation?.cascadeId,data.cockpitAccounts?.[0]?.email].join('|'):null;
    if (rev && accountRev!==rev && bridge.mode==='panel' && ui.activeView==='settings' && ui.settingsSubTab==='account') {
      accountRev=rev;
      accounts();
    }
  }
  const unsub=telemetryStore.subscribe(s=>s.telemetry,()=>{paint();layout();syncAccountTab();});
  const unsubAccount=uiStore.subscribe(s=>s.settingsSubTab,syncAccountTab);
  const unsubView=uiStore.subscribe(s=>s.activeView,()=>{if (bridge.mode==='panel') fetch();});
  function tab(name) {
    const patch=name==='account'?{activeView:'settings',settingsSubTab:'account'}:{activeView:name};
    uiStore.setState(patch,{sync:true});
  }
  on(pill,'mouseenter',()=>armHover());
  on(multi,'mouseenter',()=>armHover('multi'));
  for (const slot of slots) on(slot.el,'mouseenter',()=>{
    hovered=slot.el.dataset.metric||'';
    if (bridge.mode==='hover' && bridge.settings.capsuleHoverMode==='slot') paint();
  });
  on(host,'mouseleave',leave);
  on(host,'mousedown',e=>e.stopPropagation());
  on(pill,'click',e=>{
    e.stopPropagation();cancelLeave();
    const action=bridge.settings.capsuleClickAction;
    if (action==='none') return;
    if (bridge.mode==='panel') hide();
    else if (action==='slot_target') show('panel',hovered.startsWith('quota')?'account':hovered==='context'?'overview':'steps');
    else show('panel');
  });
  on(pill,'contextmenu',e=>{e.preventDefault();show('panel','account');});
  on(multi,'click',e=>{e.stopPropagation();show('multi');});
  return {paint,fetch,tab,view:()=>uiStore.getState().activeView,selected:()=>telemetryStore.getState().selectedConversationId,
    accounts,
    follow(){telemetryStore.setState({selectedConversationId:'',hostRouteConversationId:''});fetch();},
    dispose(){disposed=true;unsub();unsubView();unsubAccount();activity.destroy();hoverHost.destroy();instance?.dispose();}};
}
