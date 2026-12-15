import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const INSTALLED = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'CodexStatusLite');
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'CodexStatusLite';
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
try { execFileSync('reg.exe', ['DELETE', RUN_KEY, '/v', RUN_NAME, '/f'], { windowsHide: true, stdio: 'ignore' }); } catch {}
console.log('Removed autostart entry ' + RUN_NAME + '.');
if (process.argv.includes('--remove-files')) {
  const deleting = path.resolve(SRC) === path.resolve(INSTALLED);
  if (deleting) {
    spawn('cmd.exe', ['/c', 'ping -n 3 127.0.0.1 >nul & rmdir /s /q "' + INSTALLED + '"'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else {
    try { fs.rmSync(INSTALLED, { recursive: true, force: true }); } catch {}
  }
  console.log('Files will be removed: ' + INSTALLED);
}
