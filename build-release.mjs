// Build only from explicitly listed source files. Never walk the profile, the
// installed monitor, or the directory holding generated third-party assets.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const root=path.dirname(fileURLToPath(import.meta.url));
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
assert.match(pkg.version,/^\d+\.\d+\.\d+$/);
const release='codex-status-lite-v'+pkg.version+'-windows';
const files=[
  'Install.cmd','README.md','INSTALL.md','RELEASE_NOTES.md','build-release.mjs','THIRD_PARTY_NOTICES.md','LICENSES/usage-monitor-GPL-3.0.txt',
  'package.json','setup.mjs','prepare-ui.mjs','ui-delta.json','install.mjs','uninstall.mjs','status.mjs',
  'daemon.mjs','desktop.mjs','process-state.mjs','standalone.mjs','host.mjs','panel.mjs','composer-quota.mjs',
  'pool.mjs','pool-view.mjs','pool-status.ps1','analytics.mjs','cockpit.mjs','monitor.mjs','compat.mjs',
  'switch-refresh.mjs','refresh-gate.mjs','dragon-bridge.mjs','dragon-quota.mjs','install-dragon.mjs',
  'dragon-bars.ps1','verify-dragon.ps1','verify-live.mjs','test.mjs','dragon-test.mjs','switch-test.mjs',
  'update-test.mjs','composer-test.mjs','smoke.mjs'
];
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const read=(base,name)=>fs.readFileSync(path.join(base,name));
function audit(name,raw) {
  assert(!/(^|\/)(?:data|verification|runs|logs|reference|backups|\.git|node_modules)(\/|$)/i.test(name));
  assert(raw.length>0 && raw.length<=45*1024*1024 && !raw.includes(0),name+': non-source or oversized');
  const text=raw.toString('utf8');
  const forbidden=[
    /[a-z]:[\\/]+(?:users|work|documents|program files)[\\/]/i,
    /\b[A-Z0-9_.+-]+@[A-Z0-9_.-]+\.[A-Z]{2,}\b/i,
    /(?:sk-|gh[pousr]_|github_pat_|AKIA|AIza)[a-z0-9_-]{16,}/i,
    /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,
    /(?:password|api[_-]?key|secret|authorization)\s*[:=]\s*['"][^'"]{8,}['"]/i
  ];
  for (const re of forbidden) if (re.test(text)) throw Error(name+': blocked private content');
}
const opts={cwd:root,windowsHide:true,stdio:'pipe'};
const dir=path.join(root,'dist');
fs.mkdirSync(dir,{recursive:true});
if (fs.lstatSync(dir).isSymbolicLink()) throw Error('Refusing redirected output');
const work=fs.mkdtempSync(path.join(os.tmpdir(),'codex-release-'));
try {
  const zip=path.join(work,release+'.zip');
  const extracted=path.join(work,'unpacked');
  const staged=path.join(work,'staged');
  for (const name of files) {
    assert.equal(fs.lstatSync(path.join(root,name)).isFile(),true);
    const data=read(root,name);
    audit(name,data);
    const target=path.join(staged,release,name);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,name.endsWith('.cmd')?data.toString('utf8').replace(/\r?\n/g,'\r\n'):data);
  }
  const script=String.raw`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory($env:CX_STAGED,$env:CX_ZIP)
    [IO.Compression.ZipFile]::ExtractToDirectory($env:CX_ZIP,$env:CX_EXTRACT)
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {...opts,env:{...process.env,CX_STAGED:staged,CX_ZIP:zip,CX_EXTRACT:extracted}});
  const inside=path.join(extracted,release);
  assert.deepEqual(fs.readdirSync(extracted),[release]);
  const contents=fs.readdirSync(inside,{recursive:true,withFileTypes:true}).filter(d=>d.isFile())
    .map(d=>path.relative(inside,path.join(d.parentPath,d.name)).replaceAll('\\','/')).sort();
  assert.deepEqual(contents,[...files].sort());
  for (const name of contents) {
    const data=read(inside,name);
    audit(name,data);
    assert.equal(hash(data),hash(read(path.join(staged,release),name)));
  }
  const bytes=fs.readFileSync(zip);
  assert(bytes.length<=45*1024*1024);
  const sum=hash(bytes),name=path.basename(zip);
  fs.writeFileSync(path.join(dir,name),bytes);
  fs.writeFileSync(path.join(dir,'SHA256SUMS.txt'),sum+'  '+name+'\n');
  console.log(JSON.stringify({name,files:files.length,bytes:bytes.length,sha256:sum,verified:true}));
} finally {fs.rmSync(work,{recursive:true,force:true});}
