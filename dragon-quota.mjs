// Synchronous read for the pet's existing telemetry callback. No network calls.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const source=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),
  'CodexStatusLite','quota-display.v1.json');
const pending=()=>({limitId:'cockpit-api',planType:'API · 等待同步',primary:null,secondary:null,
  credits:null,fetchedAtMs:0,pool:true,stale:true});

export function choosePetQuota(original,snapshot,now,formatCountdown) {
  if (!snapshot || snapshot.schema!==1) return original;
  if (snapshot.mode==='direct') return original;
  if (snapshot.mode!=='api') return pending();
  if (!Number.isFinite(snapshot.at)||snapshot.at>now+5000||now-snapshot.at>60000 ||
      !Number.isInteger(snapshot.count)||snapshot.count<1||snapshot.count>10000) return pending();
  if (snapshot.stale && (!snapshot.lastSuccess||now-snapshot.lastSuccess>=300000)) return pending();
  const capacityPct=snapshot.count*100;
  function bucket(item,windowMinutes) {
    const remainPct=item?.remaining;
    if (!Number.isFinite(remainPct)||remainPct<0||remainPct>capacityPct) return null;
    const resetsAtMs=Number.isFinite(item.nextResetAt)?item.nextResetAt:0;
    if (resetsAtMs && resetsAtMs<=now) return null;
    const label=resetsAtMs?'下次 '+formatCountdown(resetsAtMs,now):'分批重置';
    return {windowMinutes,remainPct,capacityPct,usedPct:+(100*(capacityPct-remainPct)/capacityPct).toFixed(2),
      resetsAtMs,resetCountdown:label};
  }
  const primary=bucket(snapshot.hourly,300),secondary=bucket(snapshot.weekly,10080);
  return {limitId:'cockpit-api',pool:true,planType:'API 池 ×'+snapshot.count+(snapshot.stale?' · 缓存':''),
    primary,secondary,credits:null,fetchedAtMs:snapshot.at,source:snapshot.source,
    memberCount:snapshot.count,available:snapshot.available,stale:snapshot.stale};
}

export function petQuota(original,now,formatCountdown) {
  try {
    const stat=fs.statSync(source);
    if (!stat.isFile() || stat.size>4096) return pending();
    return choosePetQuota(original,JSON.parse(fs.readFileSync(source,'utf8')),now,formatCountdown);
  } catch (error) {return error.code==='ENOENT'?original:pending();}
}

export function poolText(q) {
  if (!q?.pool) return null;
  const lines=['Cockpit API 额度池 · '+(q.memberCount||0)+' 个绑定账号'+(q.stale?'（等待同步）':'')];
  for (const [label,item] of [['5h',q.primary],['每周',q.secondary]]) {
    lines.push('- '+label+' 窗口：'+(item?'剩余 '+item.remainPct+'% / '+item.capacityPct+'%（'+item.resetCountdown+'）':'等待 Cockpit 更新'));
  }
  return lines;
}
