import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {isMonitorProcess} from './process-state.mjs';

const INSTALLED = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'CodexStatusLite');
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'CodexStatusLite';
const STATE_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CodexStatusLite');
const pidFile = path.join(STATE_DIR, 'daemon.pid');
try {
  if (fs.existsSync(pidFile)) {
    const oldPid = Number(fs.readFileSync(pidFile, 'utf8'));
    if (isMonitorProcess(oldPid)) {
      try { process.kill(oldPid); } catch {}
    }
  }
} catch {}
try { execFileSync('reg.exe', ['DELETE', RUN_KEY, '/v', RUN_NAME, '/f'], { windowsHide: true, stdio: 'ignore' }); } catch {}
console.log('Removed autostart entry ' + RUN_NAME + '.');
if (process.argv.includes('--remove-files')) {
  if (fs.existsSync(INSTALLED)) {
    const expected=path.resolve(INSTALLED);
    if (fs.lstatSync(expected).isSymbolicLink() || fs.realpathSync(expected).toLowerCase()!==expected.toLowerCase())
      throw new Error('Refusing to remove redirected installation');
    const pkg=JSON.parse(fs.readFileSync(path.join(expected,'package.json'),'utf8'));
    if (pkg.name!=='codex-status-lite') throw new Error('Unexpected installed package');
    fs.rmSync(expected,{recursive:true,force:true});
    console.log('Removed CodexStatusLite installation; retained recovery backups.');
  }
}
