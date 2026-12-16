import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const local=process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData','Local');
export const installDir=path.join(local,'Programs','CodexStatusLite');

export function sameDaemon(line,file=path.join(installDir,'daemon.mjs')) {
  if (typeof line!=='string' || !line.trim()) return false;
  const expected=path.resolve(file).toLowerCase();
  const args=line.trim().match(/^("[^"]+"|\S+)\s+(?:"([^"]+)"|(\S+))\s*$/);
  if (!args) return false;
  const actual=args[2]||args[3];
  return path.isAbsolute(actual) && path.resolve(actual).toLowerCase()===expected;
}

export function isMonitorProcess(pid) {
  if (!Number.isSafeInteger(pid) || pid<1 || pid===process.pid) return false;
  try {process.kill(pid,0);} catch {return false;}
  const query='[Console]::OutputEncoding=[Text.Encoding]::UTF8; '+
    '(Get-CimInstance Win32_Process -Filter "ProcessId='+pid+' AND Name=\'node.exe\'" -ErrorAction Stop).CommandLine';
  const line=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',query],
    {windowsHide:true,timeout:7000,encoding:'utf8'});
  return sameDaemon(line);
}
