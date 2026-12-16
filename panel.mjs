// Local adapter for the user's installed GPLv3 Usage & Speed Monitor 1.6.4.
// The original distribution is not vendored. Pin the audited display bundle at install time.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {quotaTone} from './pool.mjs';
import {bindComposerQuota} from './composer-quota.mjs';
import {arrangePool,poolCSS} from './pool-view.mjs';
import {mountMonitor,connectWidgets} from './host.mjs';

const home=path.join(os.homedir(),'.gemini');
const installed=path.join(path.dirname(fileURLToPath(import.meta.url)),'reference');
export const referenceHashes={
  'app.js':'1ec22eb1d2c06b29df1cebd5cf4598245aed8075a6c79fce4f85274bf99004dd',
  'LICENSE':'ea06b23653cb45b429dadac70d780969387531e54ac16b2e200236426b41b0e7',
  'styles.css':'b3adea8604be7cd3acca8346ec217d1c567ebe75c90f6c124ca5bdb029dd84c7'
};
export const displayKeys=('language displayCurrency themeAccent fontScale modernUi experimentalModernUi modelDisplayMode showUpstreamModel '+
  'modelHideVendorPrefix modelHideEffortSuffix modelPlaceholderCodeMode popoverWidthMode popoverWidth topbarMultiSessionMode '+
  'showTopbarMultiSession multiSessionCapsuleStyle contextAgentMode topbarCapsuleSlots capsuleSlotConfigs capsuleHoverMode '+
  'hoverInteractive capsuleClickAction hoverModules hoverSyncOverviewMetrics hoverMetricStyle hoverMetricRows hoverMetricSizes '+
  'hoverMetricTextMode hoverMetrics hoverModuleConfigs overviewModules overviewMetricStyle overviewMetricRows overviewMetricSizes '+
  'overviewMetricTextMode overviewMetrics overviewModuleConfigs quotaDisplayMode quotaResetTimeFormat quotaPaceMarker '+
  'showStepTurnRail showStepAgentBadge showStepSpeedColor showStepFilterToolbar stepTokenComboFormat stepTableColumns '+
  'stepColumnConfigs metricStageRules contextChannelColors structurePresets').split(' ');

export function referenceAssets() {
  const source=process.env.CODEX_MONITOR_REFERENCE || path.join(home,'config','plugins','usage-monitor','sidecars','panel');
  const pinned=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'Programs','CodexStatusLite','reference');
  for (const dir of new Set([installed,pinned,source])) {
    if (!fs.existsSync(path.join(dir,'app.js'))) continue;
    const assets={};
    for (const [file,expected] of Object.entries(referenceHashes)) {
      const filename=file==='LICENSE' && dir!==installed && dir!==pinned
        ?path.resolve(dir,'..','..','LICENSE'):path.join(dir,file);
      const body=fs.readFileSync(filename);
      const hash=createHash('sha256').update(body).digest('hex');
      const legacy=file==='app.js' && hash==='6dad7512367c7360d411b9e94d51db7a289ae26a0f87b1463749f74a8e1a9018';
      if (hash!==expected && !legacy) throw new Error('Reference UI hash mismatch: '+file+'; run node prepare-ui.mjs');
      assets[file]=body.toString('utf8');
    }
    return assets;
  }
  throw new Error('Usage Monitor 1.6.4 UI missing. Run node prepare-ui.mjs first.');
}
export function displayDefaults() {
  let raw={};
  try {
    const file=path.join(home,'antigravity','sidecar_data','usage-monitor','panel','data','settings.json');
    raw=JSON.parse(fs.readFileSync(file,'utf8'));
  } catch {}
  const defaults={language:'zh-CN',fontScale:'lg',themeAccent:'host',modernUi:true,popoverWidth:580,
    topbarCapsuleSlots:['tps','ttft','context'],quotaDisplayMode:'used',quotaResetTimeFormat:'relative'};
  for (const key of displayKeys) if (Object.hasOwn(raw,key)) defaults[key]=raw[key];
  if (defaults.language==='auto') defaults.language='zh-CN';
  return defaults;
}

function adapt(source) {
  let script=source.replace(/\r\n/g,'\n');
  function swap(from,to) {
    if (!script.includes(from)) throw new Error('Reference UI incompatible at '+from.slice(0,54));
    script=script.replace(from,()=>to);
  }
  function cut(start,end,newCode) {
    const a=script.indexOf(start),b=script.indexOf(end,a+start.length);
    if (a<0 || b<0) throw new Error('Reference UI missing boundary: '+start);
    script=script.slice(0,a)+newCode+'\n'+script.slice(b);
  }
  // Do not load Antigravity's transport, host overlay or host-side accounts implementation.
  cut('async function callSidecarApi(path,','async function callSidecarApiWithCompatibility(',
    'async function callSidecarApi(path,options={}){assertRequestContext(options.context);return bridge.api(path,options);}');
  cut('// --- src/components/layout/overlayHostAnchors.js ---','// --- src/main.js ---','');
  cut('function captureSidebarHotReloadState(){','\ninit();',[
    'bridge.setup({bootstrapApp,uiStore,telemetryStore,fetchTelemetry,selectConversation,',
    'createCapsuleSlotNode,syncCapsuleSlotNodes,buildCapsuleSlotContext,resolveMultiSessionCapsuleState,',
    'LiveActivityWidget,createDynamicWidgetHost,normalizeTopbarCapsuleSlots,normalizeHoverModules,normalizeOverviewModules,',
    'setI18nLanguage,createSvgIcon,applyAppearanceToRoot});'
  ].join(''));
  swap('\ninit();','');
  // The reference build contains two nested multi-account patches. Keep the active one.
  const marker="patchAttr(cockpitMultiEl,'hidden',!showCockpitMulti);";
  const first=script.indexOf(marker);
  const last=script.indexOf(marker,first+marker.length);
  if (first<0) throw new Error('Unexpected quota template');
  if (last>=0) {
    script=script.slice(0,first)+script.slice(last);
    swap("if(!showCockpitMulti){\nconst cockpitAccs =", "const unusedPreview =");
    cut("const unusedPreview =", "patchKeyedList(poolsListEl,poolItems,{", "if(!showCockpitMulti){");
  }
  swap("const showCockpitMulti = cockpitAccs.length > 0;", "const showCockpitMulti=cockpitAccs.length>0 || (!preview && data?.apiPool?.active);");
  swap("patchAttr(cockpitSection,'hidden',cockpitEntries.length === 0);", "patchAttr(cockpitSection,'hidden',cockpitEntries.length===0 && !state.apiPool?.active);");
  // Reuse the original quota rows at both depths, without duplicating pool members.
  swap("patchKeyedList(cockpitMultiListEl,cockpitAccs,{", "bridge.arrange(cockpitMultiEl,cockpitMultiListEl,cockpitAccs,data.apiPool,patchKeyedList,{");
  swap("state.cockpitAccounts = Array.isArray(result?.cockpitAccounts)", "state.apiPool=result?.apiPool;\nstate.cockpitAccounts = Array.isArray(result?.cockpitAccounts)");
  swap("isCurrent: Boolean(acc.isCurrent),\nisCockpit: true,", "isCurrent: Boolean(acc.isCurrent),\nmember:acc.member,\nisCockpit:true,");
  swap("patchKeyedList(cockpitCardsHost,cockpitEntries,{","bridge.arrange(cockpitSection,cockpitCardsHost,cockpitEntries,state.apiPool,patchKeyedList,{");
  // The stock panel maps the bottom 15% to the same color as zero.
  // Use the unrounded remaining amount even in "used" mode and ring layouts.
  swap("const stage = hasData ? resolveMetricStageStyle('quota',usedVal,settings): null;",
    "bridge.markQuota(hasData?remVal:null,trackEl,fillEl,pctEl,ringPctEl,ringFillEl);\nconst stage = hasData ? resolveMetricStageStyle('quota',usedVal,settings): null;");
  swap("patchAttr(wrapEl,'hidden',!hasData);\nif(!hasData)return;\nconst clamped =",
    "patchAttr(wrapEl,'hidden',!hasData);\nbridge.markQuota(hasData?remVal:null,quotaLabelEl,fillEl,fillEl.parentElement);\nif(!hasData)return;\nconst clamped =");
  swap("'ovMetric.ttft': '首字延迟'", "'ovMetric.ttft': '首响应延迟'");
  swap("'ovMetric.step_cost': '本次费用'", "'ovMetric.step_cost': '本次估算费用'");
  swap('scope.add(startAsyncTelemetryLoop(2000));','');
  swap("if(!isVisibleFn())return;","if(!ctxPanel.isConnected || !ctxPanel.clientWidth)return;");
  cut("latestQuotas = quotas;\ndraftWindowMountMode = isVsCodeExtensionHost()", "if(draftWindowMountMode !== 'sidebar'){", "latestQuotas=quotas;\ndraftWindowMountMode='dual';");
  script=script.replaceAll("className: 'preview-win-title',text: 'Antigravity'","className: 'preview-win-title',text: 'Codex'");
  swap("'cons.estCost': '预估费用'", "'cons.estCost': '已计价请求估算'");
  swap("appearancePanel,\nhostI18nCard.el,\ncloudPanel,","appearancePanel,");
  swap("beginHostI18nVisit:()=> hostI18nCard.refs.beginVisit(),","beginHostI18nVisit:async()=>null,");
  swap("mountSection.el,\ncliSection.el,\nhoverSection.el,","mountSection.el,\nhoverSection.el,");
  cut("h('div',{className: 'settings-inline-row'},[\nmountModeLabelEl,", "h('div',{className: 'settings-inline-row'},[\nhoverInteractiveLabelEl,", "");
  swap("'ctx.ch.userInputTitle': '用户提问文本与上传附件'","'ctx.ch.userInputTitle': '本次输入中未命中缓存的 Token'");
  swap("'ctx.ch.toolResultsTitle': '文件读取、终端输出与工具执行返回内容'","'ctx.ch.toolResultsTitle': '本次输入中读取的缓存 Token'");
  swap("const colorScheme = detectHostColorScheme(targetEl,{fallbackHostTheme});","const colorScheme=targetEl.dataset?.cxTheme||detectHostColorScheme(targetEl,{fallbackHostTheme});");
  swap("loadHostI18n:(force = false)=> hostI18nCard.refs.load(force),","loadHostI18n:async()=>null,");
  swap("if(prev === next)return true;\nif(Boolean(prev.stepsOmitted)", "if(prev === next)return true;\nif(prev.info?.revision!==next.info?.revision || prev.activeConversation?.recentSteps?.length!==next.activeConversation?.recentSteps?.length || prev.cockpitAccounts?.[0]?.email!==next.cockpitAccounts?.[0]?.email)return false;\nif(Boolean(prev.stepsOmitted)");
  swap("hiddenChannelSet.has(entry.ch.key)||(Boolean(cfg.hideZeroChannels)&& val <= 0)","hiddenChannelSet.has(entry.ch.key)||val<=0");
  swap("'ctx.ch.userInput': '用户消息'","'ctx.ch.userInput': '新输入'");
  swap("'ctx.ch.toolResults': '工具结果'","'ctx.ch.toolResults': '缓存读取'");
  // An indexed conversation may not include a context limit. Never show the
  // reference panel's hard-coded 256k fallback as the actual Codex capacity.
  swap("conversationKey,\nstepCount,\nusedPct,\ndashOffset,", "conversationKey,\nstepCount,\nunknownContext:!ctx.limitTokens,\nusedPct,\ndashOffset,");
  swap("if(!slotCtx.hasTelemetry){\nreturn{\nhidden: false,\nmetric: 'context',",
    "if(!slotCtx.hasTelemetry || slotCtx.unknownContext){\nreturn{\nhidden:false,\nmetric:'context',");
  swap("patchAttr(ctxSegmentBar.el,'hidden',!showBar);","patchAttr(ctxSegmentBar.el,'hidden',!showBar || !ctx.limitTokens);");
  swap("valueText: isCompactUnit ? String(usedPct):", "valueText: !ctx.limitTokens?'—':isCompactUnit ? String(usedPct):");
  swap("subText: t('ovMetric.subCtxRatio',{", "subText: !ctx.limitTokens?'':t('ovMetric.subCtxRatio',{");
  swap('patchText(ctxCapSpan,', "patchText(ctxCapSpan,!ctx.limitTokens?'—':");
  swap("patchText(ctxPctSpan,showCapacity ?", "patchText(ctxPctSpan,!ctx.limitTokens?'':showCapacity ?");
  swap('return Boolean(SHOW_ACCOUNT_TAB && (isRiskyFeaturesGateOpen(settings)|| isCockpitAccountsDetected()));','return SHOW_ACCOUNT_TAB;');
  swap("{value: 'sessions',label: t('settings.subTab.sessions')},",'');
  swap("{value: 'other',label: t('settings.subTab.other')},",'');
  swap("quotaTrendCard.el,\nactiveCardHost,\ncockpitSection,\nemptyPanel,\nriskStage,","quotaTrendCard.el,\ncockpitSection,\nemptyPanel,");
  swap("const tierName = String(account?.tierName || '').trim()|| 'Google AI';",
    "const tierName = String(account?.tierName || '').trim()|| 'Codex';");
  swap("{poolKey: 'Gemini',poolLabel: 'Gemini',family: 'Gemini'},\n{poolKey: 'Claude & GPT',poolLabel: 'Claude & GPT',family: 'Claude & GPT'},",
    "{poolKey:'Codex',poolLabel:'Codex',family:'Codex',isAvailable:false},");
  swap("function formatUsd(amount,{precise = false} ={}){","function formatUsd(amount,{precise = false} ={}){\nif(!amount)return '—';");
  return script;
}

export function buildPanelScript(assets=referenceAssets(),defaults=displayDefaults()) {
  const bundle=adapt(assets['app.js']);
  const runUI='function(window,document,bridge){\n'+
    'const globalThis=window; const {Node,Element,HTMLElement,HTMLDivElement,HTMLInputElement,HTMLTextAreaElement,HTMLSelectElement,HTMLButtonElement,HTMLCanvasElement,SVGElement,Event,MouseEvent,KeyboardEvent,CustomEvent,DOMParser,MutationObserver,ResizeObserver,IntersectionObserver,navigator,location,performance,URL,Blob,FileReader,Image}=window;\n'+
    'const [setTimeout,clearTimeout,setInterval,clearInterval,requestAnimationFrame,cancelAnimationFrame,getComputedStyle,matchMedia]=["setTimeout","clearTimeout","setInterval","clearInterval","requestAnimationFrame","cancelAnimationFrame","getComputedStyle","matchMedia"].map(x=>window[x].bind(window));\n'+
    bundle+'\n}';
  return '('+mountMonitor.toString()+')('+[runUI,connectWidgets.toString(),JSON.stringify(assets['styles.css']+'\n'+poolCSS),
    JSON.stringify(defaults),JSON.stringify(displayKeys),arrangePool.toString(),quotaTone.toString(),bindComposerQuota.toString()].join(',')+')';
}
