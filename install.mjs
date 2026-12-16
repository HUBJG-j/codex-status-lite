import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {buildPanelScript,referenceAssets} from './panel.mjs';
import {isMonitorProcess} from './process-state.mjs';

const src=path.dirname(fileURLToPath(import.meta.url));
const local=process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData','Local');
const dest=path.join(local,'Programs','CodexStatusLite');
const state=path.join(local,'CodexStatusLite');
const runKey='HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const files=['daemon.mjs','uninstall.mjs','package.json','README.md','launch.vbs'];
const modules=['cockpit.mjs','analytics.mjs','monitor.mjs','panel.mjs','host.mjs','pool.mjs','pool-status.ps1','pool-view.mjs'];
const resilient=['compat.mjs','desktop.mjs','process-state.mjs','standalone.mjs','status.mjs'];
const display=['dragon-bridge.mjs','refresh-gate.mjs','dragon-quota.mjs'];
const launchers=['Open Monitor.vbs','Monitor Status.vbs'];
const refFiles=['app.js','styles.css','LICENSE'].map(name=>path.join('reference',name));
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function copyChecked(from,to,names) {
  for(const name of names){
    const file=path.join(from,name),target=path.join(to,name);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.copyFileSync(file,target);
    if(hash(file)!==hash(target)) throw new Error('Copy mismatch: '+name);
  }
}
function bundleAt(dir) {
  const pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
  if (pkg.name!=='codex-status-lite') throw new Error('Unexpected package');
  const names=pkg.version.startsWith('1.')?files:[...files,...(pkg.version==='2.0.0'?modules.slice(0,5):modules),...refFiles];
  if (!/^(1\.|2\.[01]\.)/.test(pkg.version)) names.push(...resilient,...launchers);
  if (!/^(1\.|2\.[012]\.)/.test(pkg.version)) names.push(...display);
  if (!/^(1\.|2\.[0123]\.)/.test(pkg.version)) names.push('switch-refresh.mjs');
  if (!/^(1\.|2\.[0-7]\.)/.test(pkg.version)) names.push('composer-quota.mjs');
  for(const name of names) {
    const st=fs.lstatSync(path.join(dir,name));
    if (!st.isFile()||!st.size) throw new Error('Missing '+name);
  }
  return names;
}
function stage(dir) {
  const assets=referenceAssets();
  new Function(buildPanelScript(assets,{})); // parse only: never execute the UI in Node
  copyChecked(src,dir,[...files.slice(0,4),...modules,...resilient,...display,'switch-refresh.mjs','composer-quota.mjs']);
  fs.mkdirSync(path.join(dir,'reference'),{recursive:true});
  for(const [name,data] of Object.entries(assets)) fs.writeFileSync(path.join(dir,'reference',name),data);
  const quote=s=>'Chr(34) & "'+s.replaceAll('"','""')+'" & Chr(34)';
  for (const [launcher,main] of [['launch.vbs','daemon.mjs'],[launchers[0],'standalone.mjs'],[launchers[1],'status.mjs']]) {
    const cmd=quote(process.execPath)+' & " " & '+quote(path.join(dest,main));
    const script='Set sh = CreateObject("WScript.Shell")\r\ncmd = '+cmd+'\r\n'+
      (main==='status.mjs'?'sh.Run cmd & " --show", 0, False':'sh.Run cmd, 0, False')+'\r\n';
    fs.writeFileSync(path.join(dir,launcher),'\uFEFF'+script,'utf16le');
  }
  execFileSync(process.execPath,['--input-type=module','-e',
    "import {referenceAssets} from './panel.mjs';import './daemon.mjs';import './standalone.mjs';import './status.mjs';referenceAssets()"],{cwd:dir,windowsHide:true});
}

function stopInstalled() {
  const pidFile=path.join(state,'daemon.pid');
  if (!fs.existsSync(pidFile)) return;
  const pid=Number(fs.readFileSync(pidFile,'utf8'));
  if (!Number.isSafeInteger(pid)||pid<=0) throw new Error('Invalid daemon PID');
  if (!isMonitorProcess(pid)) return;
  process.kill(pid);
}
function launch() {
  const vbs=path.join(dest,'launch.vbs');
  execFileSync('reg.exe',['ADD',runKey,'/v','CodexStatusLite','/t','REG_SZ','/d','wscript.exe //B //Nologo "'+vbs+'"','/f'],{windowsHide:true});
  spawn('wscript.exe',['//B','//Nologo',vbs],{detached:true,stdio:'ignore',windowsHide:true}).unref();
}
function deploy() {
  const mode=process.argv[2];
  if (mode && !['--restore','--check-restore','--check'].includes(mode)) throw new Error('Invalid install mode');
  fs.mkdirSync(state,{recursive:true});
  const staging=fs.mkdtempSync(path.join(state,'stage-'));
  try {
    if (mode==='--restore'||mode==='--check-restore') {
      const backup=path.resolve(process.argv[3]||'');
      if (path.dirname(backup)!==state || !/^before-v2-\d+$/.test(path.basename(backup)) || fs.lstatSync(backup).isSymbolicLink())
        throw new Error('Expected a local before-v2 backup');
      copyChecked(backup,staging,bundleAt(backup));
    } else stage(staging);
    const names=bundleAt(staging);
    if (names.includes('desktop.mjs')) execFileSync(process.execPath,['--input-type=module','-e',
      "import './daemon.mjs';import './standalone.mjs';import './status.mjs';import{referenceAssets}from'./panel.mjs';referenceAssets();"],
      {cwd:staging,windowsHide:true});
    execFileSync(process.execPath,['--check','daemon.mjs'],{cwd:staging,windowsHide:true});
    console.log('Validated '+names.length+' files; daemon SHA256 '+hash(path.join(staging,'daemon.mjs')));
    if (mode?.startsWith('--check')) return;
    let backup,previous;
    if (fs.existsSync(path.join(dest,'package.json'))) {
      previous=bundleAt(dest);
      backup=path.join(state,'before-v2-'+Date.now());
      copyChecked(dest,backup,previous);
      console.log('Backup: '+backup);
    }
    stopInstalled();
    try {
      copyChecked(staging,dest,names);
      launch();
    } catch(error) {
      if (backup) {copyChecked(backup,dest,previous);launch();}
      throw error;
    }
    console.log('Launched '+path.join(dest,'daemon.mjs'));
  } finally {
    fs.rmSync(staging,{recursive:true,force:true});
  }
}
deploy();
