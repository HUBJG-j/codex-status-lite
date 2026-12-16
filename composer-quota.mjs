// Cockpit owns the composer and the dialog. Only decorate its Codex plan
// table; never replace the enclosing button, change a route or click refresh.
export function bindComposerQuota(doc,toneOf) {
  const win=doc.defaultView;
  const selector='#cockpit-quota-details[data-cockpit-quota-details]';
  const css=doc.createElement('style');
  css.dataset.cxComposerStyle='1';
  css.textContent=[
    '[data-cx-balance="empty"]{--cx-balance:#be2334}',
    '[data-cx-balance="low"]{--cx-balance:#a45400}',
    '[data-cx-balance="good"]{--cx-balance:#087952}',
    '[data-cx-balance="muted"]{--cx-balance:var(--cockpit-muted,#818185)}',
    '[data-cx-palette="dark"] [data-cx-balance="empty"]{--cx-balance:#ff929d}',
    '[data-cx-palette="dark"] [data-cx-balance="low"]{--cx-balance:#ffbb58}',
    '[data-cx-palette="dark"] [data-cx-balance="good"]{--cx-balance:#54d5a4}',
    '[data-cockpit-quota-footer] [data-cx-balance] [data-cockpit-metric-value],'+
    selector+' .quota-percent[data-cx-balance]{color:var(--cx-balance)!important;font-weight:600}',
    selector+' [data-cx-plan-summary] .cx-capacity{display:block;color:var(--cockpit-muted,#777);font-size:10px;font-weight:400;line-height:1.4;margin-top:1px}',
    selector+' [data-cx-plan-summary] td{vertical-align:middle;font-variant-numeric:tabular-nums}',
    selector+' [data-cx-plan-summary] .quota-percent{font-size:12px;line-height:1.3}',
    selector+' [data-cx-plan-summary] .badge{white-space:normal;overflow-wrap:anywhere}'
  ].join('\n');
  doc.head.append(css);
  let dialog=null,footer=null,view=null,snapshot=null,disposed=false;
  const watcher=new win.MutationObserver(()=>sync());
  const rootWatcher=new win.MutationObserver(mutations=>{
    if (dialog?.isConnected && footer?.isConnected) return;
    if ((dialog && !dialog.isConnected) || (footer && !footer.isConnected) ||
        mutations.some(m=>[...m.addedNodes].some(n=>n.matches?.(selector+',[data-cockpit-quota-footer]')))) sync();
  });
  rootWatcher.observe(doc.body,{childList:true});

  const canonical=raw=>String(raw||'').trim().toLowerCase().replace(/^chatgpt(plus|pro|team|free|business|enterprise|go)plan$/,'$1').toUpperCase();
  const percent=n=>Number.isFinite(n)?+(n.toFixed(2))+'%':'—';
  function release() {
    if (!view) return;
    if (view.table.parentNode) view.table.replaceWith(view.original);
    if (view.health?.parentNode) view.health.replaceWith(view.oldHealth);
    view=null;
  }
  function clearFooter() {
    if (!footer) return;
    delete footer.dataset.cxPalette;
    for (const n of footer.querySelectorAll('[data-cx-balance]')) {
      delete n.dataset.cxBalance;
      if (n.cxQuotaTip!==undefined) {
        if (n.title===n.cxNewTip) n.title=n.cxQuotaTip;
        delete n.cxQuotaTip;delete n.cxNewTip;
      }
    }
  }
  function element(tag,cls,text) {
    const n=doc.createElement(tag);
    if (cls) n.className=cls;
    if (text!==undefined) n.textContent=text;
    return n;
  }
  function palette() {
    const style=win.getComputedStyle(doc.documentElement);
    return style.colorScheme==='dark' || (style.colorScheme==='normal' && win.matchMedia('(prefers-color-scheme:dark)').matches)?'dark':'light';
  }
  function footerValues() {
    return ['five-hour','weekly'].map(key=>{
      const node=footer?.querySelector('[data-cockpit-metric-key="'+key+'"]');
      const value=node?.querySelector('[data-cockpit-metric-value]')?.textContent.trim()||'';
      const number=/^\d+(?:\.\d+)?%$/.test(value)?parseFloat(value):null;
      return {node,number};
    });
  }
  function renderTable(source,groups) {
    const table=element('table','plan-table');
    table.dataset.cxPlanSummary='true';
    table.setAttribute('aria-label','Codex 账号额度 · 各套餐剩余额度合计');
    const head=table.createTHead().insertRow();
    const labels=[...source.querySelectorAll('thead th')].map(th=>th.textContent.trim());
    for (const label of labels[0]==='套餐'?['套餐','账号','5h 剩余','每周剩余']:labels) {
      const th=element('th','',label);th.scope='col';head.append(th);
    }
    const body=table.createTBody();
    for (const g of groups) {
      const tr=body.insertRow();
      const badge=element('span','badge',g.plan);
      if (/^[A-Z]{2,20}$/.test(g.plan)) badge.classList.add(g.plan.toLowerCase());
      tr.insertCell().append(badge);
      tr.insertCell().textContent=String(g.count);
      for (const value of [g.hourly,g.weekly]) {
        const cell=tr.insertCell(),capacity=g.count*100;
        const label=element('span','quota-percent',percent(value));
        label.dataset.cxBalance=toneOf(value,capacity);
        cell.append(label);
        if (Number.isFinite(value) && g.count>1) {
          const portion=percent(value/g.count);
          cell.append(element('small','cx-capacity','占池 '+portion));
          cell.title='剩余合计 '+percent(value)+' / '+capacity+'% · 每个账号满额为 100%';
        }
      }
    }
    return table;
  }
  function renderHealth(pool) {
    const result=element('span','pool-health');
    result.dataset.cxPoolHealth='true';
    const health=pool.health;
    const count=health?.available??pool.available;
    const active=element('span');
    active.append(element('i','dot '+(count?'green':'purple')),doc.createTextNode((health?'可用 ':'额度可用 ')+count+'/'+pool.count));
    result.append(active);
    if (health?.cooling) result.append(element('span','','冷却 '+health.cooling));
    if (!health && pool.exhausted) result.append(element('span','','已用尽 '+pool.exhausted));
    if (pool.paused) result.append(element('span','','已暂停 '+pool.paused));
    if (health?.abnormal) result.append(element('span','','异常 '+health.abnormal));
    return result;
  }
  function paint() {
    const pool=snapshot;
    if (!pool?.active || !pool.known || pool.stale || !pool.groups?.length ||
        pool.groups.some(g=>g.incomplete || !Number.isInteger(g.count) || g.count<=0) ||
        pool.groups.reduce((n,g)=>n+g.count,0)!==pool.count) {
      release();clearFooter();return;
    }
    const color=palette();
    const values=footerValues();
    if (footer) {
      footer.dataset.cxPalette=color;
      for (const {node,number} of values) {
        if (!node) continue;
        node.dataset.cxBalance=toneOf(number,pool.count*100);
        if (node.cxQuotaTip===undefined || node.title!==node.cxNewTip) node.cxQuotaTip=node.title;
        const ratio=Number.isFinite(number)?' · 占池 '+percent(number/pool.count):'';
        node.cxNewTip='剩余额度合计，满额 '+pool.count*100+'%'+ratio+'。0% 红色，剩余不超过 30% 橙色。';
        if (node.title!==node.cxNewTip) node.title=node.cxNewTip;
      }
    }
    const section=dialog?.querySelector('.quota-block .platform-pool[data-pool="codex"]');
    const table=section?.querySelector('table.plan-table');
    if (!section || !table || section.querySelector('.pool-head')?.getAttribute('aria-expanded')==='false') {
      release();return;
    }
    if (view && view.table!==table) release();
    const original=view?.original||table;
    const rows=[...original.tBodies[0]?.rows||[]];
    // Don't paint data from a different pool over another provider or subset.
    if (!rows.length || original.querySelectorAll('thead th').length!==4 ||
        rows.some(row=>row.cells.length!==4 || !row.querySelector('.badge') || row.querySelector('button,input,a,select'))) {
      release();return;
    }
    const plans=new Map();
    for (const row of rows) {
      const name=canonical(row.querySelector('.badge').textContent);
      const count=Number(row.cells[1].textContent.trim());
      plans.set(name,(plans.get(name)||0)+count);
    }
    if (plans.size!==pool.groups.length || pool.groups.some(g=>plans.get(canonical(g.plan))!==g.count)) {
      release();return;
    }
    // A closed native dialog can be one or more refresh cycles behind its footer.
    // For a single plan the live footer is already an unambiguous total.
    const groups=pool.groups.map(g=>({...g}));
    if (groups.length===1) for (const [idx,key] of ['hourly','weekly'].entries()) {
      const val=values[idx].number;
      if (val!==null && val>=0 && val<=groups[0].count*100) groups[0][key]=val;
    }
    const sig=JSON.stringify([groups,pool.health,pool.available,pool.exhausted,pool.paused,color]);
    const nativeHealth=section.querySelector('.pool-head .pool-health');
    if (view && view.sig===sig && view.health===nativeHealth && view.table.outerHTML===view.html &&
        view.health?.textContent===view.healthText) return;
    release();
    const replacement=renderTable(original,groups);
    replacement.dataset.cxPalette=color;
    original.replaceWith(replacement);
    const oldHealth=section.querySelector('.pool-head .pool-health');
    const health=oldHealth?renderHealth(pool):null;
    if (oldHealth) oldHealth.replaceWith(health);
    view={original,table:replacement,oldHealth,health,sig,html:replacement.outerHTML,healthText:health?.textContent};
  }
  function sync() {
    if (disposed) return;
    watcher.disconnect();
    try {
      const next=doc.querySelector(selector),nextFooter=doc.querySelector('[data-cockpit-quota-footer]');
      if (next!==dialog) {release();dialog=next;}
      if (nextFooter!==footer) {clearFooter();footer=nextFooter;}
      paint();
    } catch {release();clearFooter();}
    finally {
      if (dialog) watcher.observe(dialog,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['aria-expanded','data-view']});
      if (footer) watcher.observe(footer,{childList:true,subtree:true,characterData:true});
    }
  }
  return {
    update(data) {
      snapshot=data;
      sync();
    },
    dispose() {
      disposed=true;watcher.disconnect();rootWatcher.disconnect();release();clearFooter();css.remove();
    }
  };
}
