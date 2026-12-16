// Local-only adapter installer. This project does not distribute the pet or its binary.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

const home=os.homedir();
const local=process.env.LOCALAPPDATA||path.join(home,'AppData','Local');
const state=path.join(local,'CodexStatusLite');
const src=path.dirname(fileURLToPath(import.meta.url));
const live=path.join(home,'plugins','codex-dragon-pet');
const cache=path.join(home,'.codex','plugins','cache','personal','codex-dragon-pet','1.0.0');
const roots={live,...(fs.existsSync(cache)?{cache}:{})};
const files=['scripts/telemetry.mjs','server.mjs','bin/CodexDragonPet.dll'];
const moduleFile='scripts/dragon-quota.mjs';
const original=['8be192e5ebeb72db9b6448f8a8a420606b19c2ca67e373043386f4b92f94987f',
  '68356f74b68a554c5a5115000a9f0a3204f4b7fed929287e4f4d9de195fc7167',
  '8fca3f0501cf309cdd22bfc7a78bd5b0a730f838d44b875a6686f2ca07d32cbd'];
const digest=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const env={...process.env,CODEX_DRAGON_PET_NO_AUTOSTART:'1'};
const interpreter=process.env.PET_PWSH || 'pwsh.exe';
const runtime=path.join(local,'Programs','dotnet');
if (fs.existsSync(path.join(runtime,'dotnet.exe'))) {
  env.DOTNET_ROOT=runtime;
  env.DOTNET_ROOT_X64=runtime;
  const key=Object.keys(env).find(name=>name.toUpperCase()==='PATH')||'PATH';
  env[key]=runtime+path.delimiter+(env[key]||'');
}
const opts={windowsHide:true,env,encoding:'utf8',timeout:35000,maxBuffer:2**20};
const pwsh=(script,extra={})=>execFileSync(interpreter,['-NoProfile','-NonInteractive','-Command',script],
  {...opts,env:{...env,...extra}}).trim();
function copy(a,b) {
  fs.mkdirSync(path.dirname(b),{recursive:true});
  fs.copyFileSync(a,b);
  if (digest(a)!==digest(b)) throw Error('Copy failed: '+path.basename(b));
}
function verifySource(dir) {
  for (const [i,file] of files.entries()) {
    const p=path.join(dir,file);
    if (!fs.lstatSync(p).isFile() || digest(p)!==original[i]) throw Error('Unsupported source '+file);
  }
}
function patchScript(dir,name,search,next,header) {
  const file=path.join(dir,name);
  const body=fs.readFileSync(file,'utf8');
  if (body.split(search).length!==2) throw Error('Patch anchor mismatch: '+name);
  fs.writeFileSync(file,header+'\n'+body.replace(search,()=>next));
}
function build(dir) {
  for (const name of files.slice(0,2)) copy(path.join(live,name),path.join(dir,name));
  copy(path.join(src,'dragon-quota.mjs'),path.join(dir,moduleFile));
  patchScript(dir,files[0],'const quota = normalizeRateLimits(latestRateLimits, latestRateLimitsTs, nowMs);',
    'const quota = petQuota(normalizeRateLimits(latestRateLimits, latestRateLimitsTs, nowMs), nowMs, formatCountdown);',
    "import {petQuota} from './dragon-quota.mjs';");
  patchScript(dir,files[1],'  if (q) {',
    "  if (q?.pool) { lines.push(...poolText(q)); } else if (q) {",
    "import {poolText} from './scripts/dragon-quota.mjs';");
  fs.mkdirSync(path.join(dir,'bin'),{recursive:true});
  const msg=execFileSync(interpreter,['-NoProfile','-NonInteractive','-File',path.join(src,'dragon-bars.ps1'),
    '-InputFile',path.join(live,files[2]),'-OutputFile',path.join(dir,files[2])],opts);
  console.log(msg.trim());
}
function check(dir) {
  for (const file of files.slice(0,2)) execFileSync(process.execPath,['--check',path.join(dir,file)],opts);
  for (const f of ['assets','bin','scripts']) {
    fs.cpSync(path.join(live,f),path.join(dir,f),{recursive:true,force:false,errorOnExist:false});
  }
  const exe=path.join(dir,'bin','CodexDragonPet.exe');
  execFileSync(exe,['--self-test'],{...opts,cwd:dir});
  console.log('Isolated WPF self-test: passed');
}
function copyTo(targets,dir,names) {
  for (const name of names) copy(path.join(dir,name),path.join(targets,name));
}
function running() {
  const result=pwsh(String.raw`Get-CimInstance Win32_Process -Filter "Name='CodexDragonPet.exe'" | Where-Object { $_.ExecutablePath -eq $env:CX_PET_EXE } | ForEach-Object { "$($_.ProcessId),$([int]($_.CommandLine -match '--follow-codex'))" }`,
    {CX_PET_EXE:path.join(live,'bin','CodexDragonPet.exe')});
  if (!result) return null;
  if (!/^\d+,[01]$/.test(result)) throw Error('Ambiguous running pet instance');
  const [id,follow]=result.split(',');
  return {pid:Number(id),follow:follow==='1'};
}
async function restart(info) {
  if (!info) return;
  const p=spawn(path.join(live,'bin','CodexDragonPet.exe'),info.follow?['--follow-codex']:[],
    {env,cwd:live,windowsHide:true,detached:true,stdio:'ignore'});
  await new Promise((resolve,reject)=>{p.once('spawn',resolve);p.once('error',reject);});
  p.unref();
  await sleep(3000);
  const started=running();
  if (!started || started.pid!==p.pid) throw Error('Pet restart not confirmed');
  console.log('Resumed pet, pid='+p.pid+', follow='+started.follow);
}

// Update only the quota adapter on an existing installation. The WPF binary
// and the original rollback manifest remain untouched.
const priorHelper='539d78a52d603c929173fb7410c25700d6c5a8d3eb6b1256aeba1ae927e6d111';
async function changeHelper(action) {
  const restoring=action.endsWith('restore-helper');
  const checking=action.startsWith('--check-');
  const base=path.join(src,'dragon-quota.mjs');
  const current=restoring?digest(base):priorHelper;
  const backup=restoring?path.resolve(process.argv[3]||''):path.join(state,'dragon-helper-'+Date.now());
  if (restoring && (path.dirname(backup)!==state || !/^dragon-helper-\d+$/.test(path.basename(backup)) ||
      fs.lstatSync(backup).isSymbolicLink())) throw Error('Unexpected helper backup path');
  const stage=fs.mkdtempSync(path.join(state,'pet-helper-check-'));
  try {
    for (const [key,root] of Object.entries(roots)) {
      if (digest(path.join(root,moduleFile))!==current) throw Error('Unexpected pet adapter version');
      if (restoring && digest(path.join(backup,key,moduleFile))!==priorHelper) throw Error('Unexpected backup version');
    }
    const replacement=restoring?path.join(backup,'live',moduleFile):base;
    copy(replacement,path.join(stage,moduleFile));
    copyTo(stage,live,files);
    check(stage);
    if (digest(path.join(stage,moduleFile))!==digest(replacement)) throw Error('Staged helper mismatch');
    if (checking) return;
    for (const [key,root] of Object.entries(roots)) {
      if (!restoring) copyTo(path.join(backup,key),root,[moduleFile]);
      copyTo(path.join(stage,'rollback',key),root,[moduleFile]);
    }
    console.log('Pet quota helper backup: '+backup);
    const info=running();
    if (info) {
      process.kill(info.pid);
      await sleep(900);
      if (running()) throw Error('Another pet is running');
    }
    try {
      for (const root of Object.values(roots)) copy(replacement,path.join(root,moduleFile));
      await restart(info);
    } catch (e) {
      for (const [key,root] of Object.entries(roots)) copyTo(root,path.join(stage,'rollback',key),[moduleFile]);
      if (info && !running()) await restart(info);
      throw e;
    }
    console.log('Verified quota helper SHA256 '+digest(replacement));
  } finally {fs.rmSync(stage,{recursive:true,force:true});}
}

async function main() {
  const mode=process.argv[2]||'--check';
  if (['--update-helper','--restore-helper','--check-update-helper','--check-restore-helper'].includes(mode)) return changeHelper(mode);
  const restore=['--check-restore','--restore'].includes(mode);
  if (!restore && !['--check','--apply'].includes(mode)) throw Error('Unexpected action');
  fs.mkdirSync(state,{recursive:true});
  const stage=fs.mkdtempSync(path.join(state,'pet-stage-'));
  let backup,hashes;
  try {
    if (restore) {
      backup=path.resolve(process.argv[3]||'');
      if (path.dirname(backup)!==state || !/^before-dragon-\d+$/.test(path.basename(backup)) || fs.lstatSync(backup).isSymbolicLink())
        throw Error('Expected an original local pet backup');
      for (const key of Object.keys(roots)) verifySource(path.join(backup,key));
      copyTo(stage,path.join(backup,'live'),files);
    } else {
      for (const root of Object.values(roots)) {
        verifySource(root);
        if (fs.existsSync(path.join(root,moduleFile))) throw Error('Pet helper already present');
      }
      build(stage);
    }
    check(stage);
    if (restore) verifySource(stage);
    if (mode.startsWith('--check')) return;
    if (!restore) {
      const current=JSON.parse(fs.readFileSync(path.join(state,'quota-display.v1.json'),'utf8'));
      if (current.schema!==1 || Date.now()-current.at>60000) throw Error('Start the updated monitor before activating the pet adapter');
      backup=path.join(state,'before-dragon-'+Date.now());
      for (const [key,root] of Object.entries(roots)) copyTo(path.join(backup,key),root,files);
      hashes=Object.fromEntries([...files,moduleFile].map(f=>[f,digest(path.join(stage,f))]));
      fs.writeFileSync(path.join(backup,'installed.json'),JSON.stringify(hashes,null,2));
    } else {
      hashes=JSON.parse(fs.readFileSync(path.join(backup,'installed.json'),'utf8'));
      for (const root of Object.values(roots)) for (const file of [...files,moduleFile]) {
        if (digest(path.join(root,file))!==hashes[file]) throw Error('Installed files have changed; not overwriting');
      }
    }
    console.log('Original files: '+backup);
    const info=running();
    if (info) {
      process.kill(info.pid);
      await sleep(850);
      if (running()) throw Error('Another pet instance is already running');
    }
    try {
      for (const [key,root] of Object.entries(roots)) {
        if (!restore) copyTo(root,stage,[moduleFile,...files]);
        else {
          copyTo(root,path.join(backup,key),files);
          fs.unlinkSync(path.join(root,moduleFile));
          verifySource(root);
        }
      }
      await restart(info);
    } catch (e) {
      if (!restore && !running()) {
        for (const [key,root] of Object.entries(roots)) {
          copyTo(root,path.join(backup,key),files);
          const helper=path.join(root,moduleFile);
          if (fs.existsSync(helper) && digest(helper)===hashes[moduleFile]) fs.unlinkSync(helper);
        }
        await restart(info);
      }
      throw e;
    }
    console.log('Verified '+Object.keys(roots).length+' pet installation(s)');
  } finally {
    fs.rmSync(stage,{recursive:true,force:true});
  }
}
await main();
