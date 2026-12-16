import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {isMonitorProcess,installDir} from './process-state.mjs';

const local=process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local');
const state=path.join(local,'CodexStatusLite');

export function summary(health,running,now=Date.now()) {
  if (!running) return '监控进程未运行。请双击安装目录中的 launch.vbs 重新启动。';
  if (!health || !Number.isFinite(Date.parse(health.time)) || now-Date.parse(health.time)>90000)
    return '监控进程正在运行，尚未收到最近的状态。可打开独立面板。';
  const states={
    connected:'已连接 Codex',
    'waiting-for-codex':'等待 Codex 或桌面集成接口',
    'floating-fallback':'顶栏位置改变，已使用角落悬浮入口',
    reconnecting:'正在重连 Codex',
    starting:'正在启动'
  };
  const anchors={titlebar:'顶栏',composer:'输入框上方',floating:'窗口角落'};
  const lines=[states[health.state]||'等待重连'];
  if (anchors[health.anchor]) lines.push('入口：'+anchors[health.anchor]);
  if (health.cockpit==='ok') lines.push('Cockpit：'+health.accounts+' 个账号，API 绑定 '+(health.members??'未知'));
  else lines.push('Cockpit：'+(health.cockpit==='waiting'?'等待数据':health.cockpit||'尚未读取'));
  const sw=health.switchRefresh;
  if (sw?.last) {
    const label={refreshed:'刷新成功','fresh-cache':'已使用最新额度',refreshing:'正在刷新',
      failed:'刷新失败，暂停额外请求',coalesced:'已合并',superseded:'目标已改变'}[sw.last.state]||'等待';
    lines.push('最近切换：'+(sw.last.kind==='api'?'API 成员':'直连账号')+' · '+label+' · '+new Date(sw.last.at).toLocaleTimeString('zh-CN'));
    if (sw.last.targets) lines.push('切入 '+sw.last.incoming+'，切出 '+sw.last.outgoing+
      '；刷新 '+sw.last.refreshed+'，复用 '+sw.last.cached+'，跳过 '+sw.last.skipped+'，失败 '+sw.last.failed);
  }
  lines.push('最近检查：'+new Date(health.time).toLocaleString('zh-CN'));
  if (health.state!=='connected') lines.push('备用入口：安装目录中的 Open Monitor.vbs');
  return lines.join('\n');
}
if (import.meta.main) {
  let pid=0,health,running=false;
  try {
    pid=Number(fs.readFileSync(path.join(state,'daemon.pid'),'utf8'));
    running=isMonitorProcess(pid);
    const saved=JSON.parse(fs.readFileSync(path.join(state,'health.json'),'utf8'));
    if (saved.pid===pid) health=saved;
  } catch {}
  const text=summary(health,running);
  console.log(text);
  if (process.argv.includes('--show')) {
    const ps="Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show($env:CX_MONITOR_STATUS,'Codex 用量监控')";
    spawn('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(ps,'utf16le').toString('base64')],
      {windowsHide:true,env:{...process.env,CX_MONITOR_STATUS:text},stdio:'ignore',cwd:installDir});
  }
}
