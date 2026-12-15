import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const DEST = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'CodexStatusLite');
const FILES = ['daemon.mjs', 'uninstall.mjs', 'package.json', 'README.md'];
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'CodexStatusLite';

fs.mkdirSync(DEST, { recursive: true });
const STATE_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CodexStatusLite');
const pidFile = path.join(STATE_DIR, 'daemon.pid');
try {
  if (fs.existsSync(pidFile)) {
    const oldPid = Number(fs.readFileSync(pidFile, 'utf8'));
    if (oldPid && oldPid !== process.pid) {
      try { process.kill(oldPid); } catch {}
    }
  }
} catch {}
for (const name of FILES) {
  const src = path.join(SRC, name);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(DEST, name));
}
const nodeExe = process.execPath;
const daemonPath = path.join(DEST, 'daemon.mjs');
const vbs = [
  'Set sh = CreateObject("WScript.Shell")',
  'cmd = Chr(34) & "' + nodeExe.replace(/"/g, '""') + '" & Chr(34) & " " & Chr(34) & "' + daemonPath.replace(/"/g, '""') + '" & Chr(34)',
  'sh.Run cmd, 0, False',
  '',
].join('\r\n');
const vbsPath = path.join(DEST, 'launch.vbs');
fs.writeFileSync(vbsPath, vbs, 'utf8');
const runValue = 'wscript.exe //B //Nologo "' + vbsPath + '"';
execFileSync('reg.exe', ['ADD', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', runValue, '/f'], { windowsHide: true });
spawn('wscript.exe', ['//B', '//Nologo', vbsPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
console.log('Installed CodexStatusLite to ' + DEST);
console.log('Autostart: HKCU Run\\' + RUN_NAME + ' = ' + runValue);
console.log('Daemon will attach to Codex CDP port 9229 when Codex is launched from Cockpit.');
