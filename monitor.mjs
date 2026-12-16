import {preparePool} from './pool.mjs';
import {CockpitData,publicAccounts} from './cockpit.mjs';
import {combineUsage,catalog,conversation,mergeSession,rangeFor,consumption,normalizeUsage} from './analytics.mjs';

export class Monitor {
  constructor(source=new CockpitData()) {
    this.source=source;
    this.cache=new Map();
    this.running=[];
    this.revision=-1;
    this.indexed=null;
    this.service=null;
  }
  refresh(force=false) {
    return this.source.refresh(force);
  }
  updateIndex(titles) {
    this.revision=this.source.revision;
    if (this.indexed===this.source.usage && this.service===this.source.serviceUsage && this.titles===titles) return;
    this.titles=titles;
    if (this.indexed!==this.source.usage) {
      this.indexed=this.source.usage;
      this.baseRows=normalizeUsage(this.indexed);
    }
    this.service=this.source.serviceUsage;
    this.rows=combineUsage(this.baseRows,normalizeUsage(this.service||[]));
    this.conversations=catalog(this.rows,titles);
    this.bySession=new Map();
    for (const row of this.rows) {
      if (!this.bySession.has(row.id)) this.bySession.set(row.id,[]);
      this.bySession.get(row.id).push(row);
    }
    this.cache.clear();
  }
  respond(request,hostId,titles,lookup,now=Date.now()) {
    this.updateIndex(titles);
    const {accounts,issue}=this.source;
    const isList=request.kind==='accounts';
    const visible=Boolean(request.open);
    const params=new URLSearchParams(String(request.query||'').slice(0,1600));
    const scope=params.get('scope');
    const wanted=params.get('conversationId');
    const id=wanted && (this.bySession.has(wanted) || titles.has(wanted))?wanted:hostId;
    const lastService=this.bySession.get(id)?.findLast(r=>r.service && r.account);
    const binding=this.source.boundId??accounts.find(a=>a.isCurrent)?.id;
    const {ordered,pool}=preparePool(accounts,this.source.members,this.source.native,binding,lastService?.account,now);
    if (this.source.stale) {
      pool.stale=true;
      pool.lastSuccess=this.source.lastSuccess;
    }
    const routed=pool.active;
    const state=publicAccounts(ordered,now,Boolean(request.masked),isList);
    state.apiPool=pool;
    if (routed) {
      state.account={tierName:'API 服务',tierId:'api'};
      const hasData=pool.groups.some(g=>g.hourly!=null || g.weekly!=null);
      state.quotas.meta={hasOfficialData:hasData,isStale:Boolean(pool.stale||!pool.known),refreshFailed:false};
    } else if (this.source.stale) state.quotas.meta.isStale=true;
    if (isList) return state;
    const tracker=id?lookup(id):null;
    const title=titles.get(id)||this.conversations.find(c=>c.cascadeId===id)?.title||(id?'Codex · '+id.slice(-8):'未选择会话');
    const rows=mergeSession(this.bySession.get(id)||[],tracker?.calls||[]);
    const active=conversation(id,title,rows,tracker,visible && request.steps);
    const isRunning=active.isRunning;
    const last=rows.at(-1)?.at;
    const catalogItem={cascadeId:id,title,isRunning,isCurrentSelected:true,stepCount:rows.length,
      latestTokPerSec:active.latestTokPerSec,modelShort:active.latestModelShort,
      lastModifiedMs:last||0,lastModifiedTime:last?new Date(last).toISOString():'',contextUsedPct:active.context.usedPct};
    const conversations=id?[catalogItem,...this.conversations.filter(c=>c.cascadeId!==id)]:this.conversations.slice();
    const fresh=accounts.map(a=>a.quota?.updatedAt).filter(Boolean);
    const info={issue,routed,switchRefresh:this.source.switches?.last,stale:this.source.stale,lastSuccess:this.source.lastSuccess,attributedAt:routed?lastService?.at:0,indexAt:this.source.usage.at(-1)?.ts*1000,count:accounts.length,quotaAt:fresh.length?Math.min(...fresh):0,
      historyAt:this.rows.at(-1)?.at||0,currentKnown:Boolean(state.account.email),revision:this.revision};
    const runningConversations=this.running.filter(x=>x.cascadeId!==id);
    if (isRunning) runningConversations.unshift({...catalogItem,isMainRunning:true,subagents:[],
      mainActivity:{phase:'generating',label:'运行中',startedAtMs:tracker?.lastInputTs||last}});
    for (const item of runningConversations) {
      if (!conversations.some(x=>x.cascadeId===item.cascadeId)) conversations.push(item);
    }
    const result={...state,info,hostPlatform:'win32',activeConversation:active,conversations,
      runningConversations,
      generatedAt:now,connected:true,appSource:'codex',available:true};
    if (scope==='conversation') return {...result,scope};
    const rangeKey=params.get('range')||'today';
    const summarize=key=>{
      const range=rangeFor(key,now,state.quotas.activePool,this.rows[0]?.at,params.get('startMs'),params.get('endMs'));
      const tag=JSON.stringify([id,key,range.startMs,Math.floor(range.endMs/60000)]);
      if (!this.cache.has(tag)) {
        if (this.cache.size>=16) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(tag,consumption(this.rows,range,id,titles,this.revision,now));
      }
      const cached=this.cache.get(tag);
      return {...cached,consumption:{...cached.consumption,revision:this.revision}};
    };
    if (scope==='consumption-presets') {
      const ranges={};
      for (const key of ['cycle','today','24h','7d','14d','30d','all']) {
        const value=summarize(key);
        ranges[key]={...value.consumption,modelBreakdown:value.modelBreakdown};
      }
      return {scope,ranges,usageRevision:this.revision};
    }
    const totals=summarize(rangeKey);
    if (scope==='consumption') return {scope,...totals};
    if (visible && request.full) return {...result,...totals};
    return {...result,conversations:conversations.slice(0,2),modelBreakdown:totals.modelBreakdown,
      consumption:{revision:this.revision,account:totals.consumption.account,session:totals.consumption.session,
        selectedRange:totals.consumption.selectedRange}};
  }
}
