// Use the original list renderer for both levels. Keep an independent keyed list per
// parent so refreshes do not move live elements out of the original renderer's cache.
export function arrangePool(parent,list,rows,pool,patch,original,quotaTone) {
  const doc=parent.ownerDocument;
  const make=(name,cls,text='')=>{
    const node=doc.createElement(name);
    node.className=cls;
    if (text) node.textContent=text;
    return node;
  };
  const poolMode=Boolean(pool?.active);
  const direct=rows.filter(a=>!poolMode || !a.member);
  const members=rows.filter(a=>a.member);
  const options={...original,
    sigFn:(entry,...args)=>JSON.stringify([original.sigFn(entry,...args),entry.member,poolMode]),
    updateRow:(refs,entry,...args)=>{
      original.updateRow(refs,entry,...args);
      const member=entry.member;
      const anchor=refs.curTag||refs.statePill;
      if (!anchor) return;
      if (!refs.cxStatus) {
        refs.cxStatus=make('span','cx-member-status');
        anchor.before(refs.cxStatus);
      }
      const tag=refs.cxStatus;
      tag.hidden=!member;
      if (member) {
        tag.dataset.tone=member.tone;
        tag.textContent=(poolMode?'':'API · ')+(member.recent?'本会话最近 · ':'')+member.reason;
        const reset=member.recoveryAt?new Date(member.recoveryAt).toLocaleString('zh-CN',{
          month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'
        }):'';
        tag.title='Cockpit API 服务成员'+(member.recent?' · 本会话最近一次成功请求':'')+' · '+member.reason+
          (reset?' · 预计恢复 '+reset:'');
      }
    }
  };
  patch(list,direct,options);
  list.hidden=!direct.length;
  if (!pool || (!poolMode && !pool.count)) {
    list.cxPool?.container.remove();
    list.cxPool=null;
    return;
  }
  let view=list.cxPool;
  if (!view) {
    const container=make('section','cx-api');
    const toggle=make('button','cx-api-toggle');
    toggle.type='button';
    const head=make('span','cx-api-head');
    const title=make('strong','cx-api-name','API 额度池');
    const current=make('span','status-tag state-synced cx-api-current','当前模式');
    const count=make('span','cx-api-count');
    const arrow=make('span','cx-api-arrow','›');
    head.append(title,current,count,arrow);
    const groups=make('span','cx-api-groups');
    const meta=make('span','cx-api-meta');
    toggle.append(head,groups,meta);
    const child=make('div','cx-api-children '+list.className);
    const note=make('div','cx-api-note');
    const wrap=make('div','cx-api-submenu');
    wrap.append(child,note);
    wrap.hidden=true;
    toggle.setAttribute('aria-expanded','false');
    toggle.addEventListener('click',e=>{
      e.stopPropagation();
      wrap.hidden=!wrap.hidden;
      toggle.setAttribute('aria-expanded',String(!wrap.hidden));
    });
    container.append(toggle,wrap);
    view=list.cxPool={container,toggle,current,count,arrow,groups,meta,wrap,child,note};
  }
  const {container,toggle,current,count,groups,meta,wrap,child,note}=view;
  if (poolMode && list.previousElementSibling!==container) list.before(container);
  if (!poolMode && list.nextElementSibling!==container) list.after(container);
  if (container.dataset.mode!==(poolMode?'api':'direct')) {
    container.dataset.mode=poolMode?'api':'direct';
    wrap.hidden=true;
    toggle.setAttribute('aria-expanded','false');
  }
  current.hidden=!poolMode;
  count.textContent=pool.known?pool.count+' 个绑定账号':'绑定清单暂不可用';
  toggle.title=pool.official?'Cockpit 窗口显示的额度池剩余值。点击查看绑定账号。':
    '按 Cockpit 已绑定、未暂停账号的剩余额度合计；每个完整账号计 100%。点击查看详情。';
  const sig=JSON.stringify(pool.groups);
  if (groups.dataset.sig!==sig) {
    groups.dataset.sig=sig;
    groups.replaceChildren();
    for (const g of pool.groups) {
      const line=make('span','cx-api-plan');
      line.append(make('span','cx-api-tier',g.plan+' ('+g.count+')'));
      for (const [name,val] of [['5h',g.hourly],['周',g.weekly]]) {
        const cell=make('span','cx-api-cell');
        const top=make('span','cx-api-top');
        top.append(make('span','',name+' 剩余'),make('b','cx-api-value',val==null?'—':val+'%'));
        const track=make('span','cx-api-track');
        const fill=make('span','cx-api-fill');
        const p=val==null?0:Math.min(100,val/Math.max(1,g.count));
        fill.style.width=p+'%';
        const tone=quotaTone(val,g.count*100);
        cell.dataset.cxQuota=tone;
        if (tone==='empty' || tone==='low') cell.title=tone==='empty'?'额度已用尽':'剩余额度偏低（不超过总容量的 30%）';
        track.append(fill);
        cell.append(top,track);
        line.append(cell);
      }
      groups.append(line);
    }
  }
  const h=pool.health;
  const parts=[];
  if (!pool.known) parts.push('等待 Cockpit 更新');
  else if (!pool.count) parts.push('尚未绑定账号');
  else if (h) {
    parts.push('可用 '+h.available+'/'+h.total);
    for (const [key,name] of [['cooling','冷却'],['abnormal','异常'],['missing','缺失'],['auth','鉴权'],['limited','额度']]) {
      if (h[key]) parts.push(name+' '+h[key]);
    }
  } else {
    parts.push('额度可用 '+pool.available+'/'+pool.count);
    if (pool.exhausted) parts.push('额度用尽 '+pool.exhausted);
    if (pool.missing) parts.push('缺失 '+pool.missing);
  }
  if (pool.paused) parts.push('已暂停 '+pool.paused);
  const snapshot=pool.lastSuccess?new Date(pool.lastSuccess).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'';
  meta.textContent=parts.join(' · ')+'  ·  '+(pool.stale?'重连中 · 上次快照 '+snapshot:pool.official?'Cockpit':'Cockpit 缓存');
  note.textContent=pool.missing?'有 '+pool.missing+' 个绑定账号未在 Codex 清单中找到。':
    !pool.official && pool.groups.some(g=>g.incomplete)?'仅合计有数据且未暂停的窗口。':'';
  note.hidden=!note.textContent;
  if (!poolMode) {
    note.textContent='当前为账号直连，API 绑定状态已标在上方各账号旁。';
    note.hidden=false;
  }
  patch(child,poolMode?members:[],options);
}

export const poolCSS=[
  '.cx-api{display:flex;flex-direction:column;gap:4px;width:100%;min-width:0;background:var(--modern-surface-card);border-radius:var(--radius-sm);color:var(--text-primary)}',
  '.cx-api-toggle{width:100%;display:flex;flex-direction:column;gap:8px;padding:10px;background:color-mix(in srgb,var(--accent-primary,#3478eb) 5%,transparent);color:inherit;border:1px solid color-mix(in srgb,var(--accent-primary,#3478eb) 17%,transparent);border-radius:var(--radius-sm);font:inherit;font-size:var(--fs-xs,12px);cursor:pointer;text-align:start}',
  '.cx-api-toggle:hover{background:color-mix(in srgb,var(--accent-primary,#3478eb) 9%,transparent)}',
  '.cx-api-head,.cx-api-plan,.cx-api-top{display:flex;align-items:center;gap:7px;width:100%}',
  '.cx-api-name,.cx-api-value{font-weight:650;font-size:var(--fs-sm,13px);color:var(--text-primary)}',
  '.cx-api-count{margin-left:auto;color:var(--text-secondary)}',
  '.cx-api-arrow{display:inline-block;font:20px/14px system-ui;transition:transform .16s}',
  '.cx-api-toggle[aria-expanded=true] .cx-api-arrow{transform:rotate(90deg)}',
  '.cx-api-groups{display:grid;gap:9px;width:100%}.cx-api-plan{gap:15px}.cx-api-tier{font-weight:600;color:var(--text-secondary);font-size:11px}',
  '.cx-api-cell{flex:1;display:grid;gap:5px;font-variant-numeric:tabular-nums}.cx-api-top{justify-content:space-between;color:var(--text-secondary)}',
  '.cx-api-track{display:block;overflow:hidden;border-radius:6px;background:color-mix(in srgb,currentColor 9%,transparent);height:5px}',
  '.cx-api-fill{display:block;background:var(--accent-primary,#276bdf);height:100%;border-radius:6px}',
  '.cx-api-meta,.cx-api-note{color:var(--text-secondary);font-size:11px}.cx-api-note{line-height:1.6;padding:6px 10px}',
  '.cx-api-submenu{border-inline-start:2px solid color-mix(in srgb,var(--accent-primary,#3478eb) 25%,transparent);margin:4px 0 4px 9px;padding-inline-start:7px}',
  '.cx-member-status{font-size:11px;line-height:1.5;flex-shrink:0;color:var(--text-secondary);font-weight:500}.cx-member-status[data-tone=good]{color:light-dark(#087957,#54cda1)}',
  ':root{--cx-low-ink:#995000;--cx-low-bar:#e28a10;--cx-empty-ink:#bd242b;--cx-empty-bar:#dc3545}',
  ':root[data-cx-theme=dark]{--cx-low-ink:#ffbf64;--cx-low-bar:#f5a623;--cx-empty-ink:#ff9399;--cx-empty-bar:#ff616c}',
  '[data-cx-quota=low],.cx-member-status[data-tone=low]{--cx-ink:var(--cx-low-ink);--cx-bar:var(--cx-low-bar)}',
  '[data-cx-quota=empty],.cx-member-status[data-tone=empty]{--cx-ink:var(--cx-empty-ink);--cx-bar:var(--cx-empty-bar)}',
  '.cx-member-status:is([data-tone=low],[data-tone=empty]){color:var(--cx-ink);background:color-mix(in srgb,var(--cx-bar) 10%,transparent);padding:1px 6px;border-radius:5px;font-weight:600}',
  ':is([data-cx-quota=low],[data-cx-quota=empty]):is(.quota-win-pct,.quota-ring-pct,.settings-account-quota),.cx-api-cell:is([data-cx-quota=low],[data-cx-quota=empty]) .cx-api-value{color:var(--cx-ink)!important;font-weight:600}',
  '.progress-fill:is([data-cx-quota=low],[data-cx-quota=empty]),.cx-api-cell:is([data-cx-quota=low],[data-cx-quota=empty]) .cx-api-fill{background:var(--cx-bar)!important}',
  '.quota-ring-fill:is([data-cx-quota=low],[data-cx-quota=empty]){stroke:var(--cx-bar)!important}',
  '.progress-track[data-cx-quota=empty],.cx-api-cell[data-cx-quota=empty] .cx-api-track{background:repeating-linear-gradient(125deg,color-mix(in srgb,var(--cx-bar) 14%,transparent) 0 4px,color-mix(in srgb,var(--cx-bar) 29%,transparent) 4px 6px)!important}',
  '.cx-api [hidden],.cx-member-status[hidden],.cockpit-multi-list[hidden],.account-cards-stack[hidden]{display:none!important}',
  '@media(max-width:420px){.cx-api-plan{gap:9px}.cx-api-tier{max-width:50px}.cx-api-top{font-size:11px}.cx-api-toggle{padding:8px}.cx-api-head{gap:4px}.cockpit-multi-acc-head{flex-wrap:wrap}}'
].join('\n');
