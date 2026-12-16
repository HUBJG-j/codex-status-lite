// Fetch the original GPLv3 UI from its publisher, or accept that exact ZIP offline.
// Nothing in the archive is executed. Only three allowlisted entries are read.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {buildPanelScript,referenceHashes} from './panel.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
const dest=path.join(root,'reference');
const url='https://github.com/yuhuan-dev/antigravity-usage-monitor/releases/download/v1.6.4/usage-monitor.zip';
const archiveHash='f657e0b3fe3e8500d0457b514786ea03a03bd5fce51d0744d4e4f8a4a9a2f31e';
const inputHashes={
  'app.js':'8acb681ef43db0607d60b172cc8a50a5b4e14cb552d8d5aa1e1a90a76e04780b',
  'styles.css':'ee9e9b570da10edef934d94681b8125bd19648b314c2bab64d36e3f9d66d0861',
  LICENSE:referenceHashes.LICENSE
};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function checkAssets(assets,hashes) {
  for (const [name,digest] of Object.entries(hashes)) {
    if (sha(assets[name])!==digest) throw Error('Unexpected SHA-256: '+name);
  }
}
function readAssets(dir) {
  return Object.fromEntries(Object.keys(inputHashes).map(name=>[name,fs.readFileSync(path.join(dir,name),'utf8')]));
}
export function assemble(assets,delta) {
  checkAssets(assets,inputHashes);
  const lines=assets['app.js'].split('\n');
  let upper=lines.length;
  for (const item of [...delta.app].reverse()) {
    const {line,remove,add}=item;
    const i=line-1;
    if (!Number.isInteger(line)||i<0||!Number.isInteger(remove)||remove<0||i+remove>upper||
        !Array.isArray(add)||!add.every(t=>typeof t==='string')) throw Error('Invalid UI edit');
    lines.splice(i,remove,...add);
    upper=i;
  }
  const result={'app.js':lines.join('\n'),'styles.css':assets['styles.css']+delta.appendCss.join('\n'),LICENSE:assets.LICENSE};
  checkAssets(result,referenceHashes);
  new Function(buildPanelScript(result,{})); // syntax check, not invocation
  return result;
}
function extract(file,temp) {
  if (fs.statSync(file).size!==2047304 || sha(fs.readFileSync(file))!==archiveHash)
    throw Error('Not the official v1.6.4 usage-monitor.zip (SHA-256 mismatch).');
  const script=String.raw`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $z=[IO.Compression.ZipFile]::OpenRead($env:CX_ARCHIVE)
    try {
      foreach ($entry in 'usage-monitor/sidecars/panel/app.js','usage-monitor/sidecars/panel/styles.css','usage-monitor/LICENSE') {
        $f=$z.GetEntry($entry)
        if (-not $f -or $f.Length -gt 5000000) { throw 'Unexpected upstream file' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($f,(Join-Path $env:CX_OUTPUT $f.Name),$false)
      }
    } finally { $z.Dispose() }
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    env:{...process.env,CX_ARCHIVE:file,CX_OUTPUT:temp},windowsHide:true,timeout:30000,stdio:'pipe'
  });
}
function main() {
  const args=process.argv.slice(2);
  if (args.length===1 && args[0]==='--help') {
    console.log('node prepare-ui.mjs [--zip <official usage-monitor.zip>]');return;
  }
  if (args.length && (args.length!==2||args[0]!=='--zip'||!args[1])) throw Error('Use --zip <usage-monitor.zip> or no arguments.');
  if (process.platform!=='win32') throw Error('Windows is required.');
  const [major,minor]=process.versions.node.split('.').map(Number);
  if (major<24 || (major===24 && minor<2)) throw Error('Node.js 24.2+ is required.');
  if (fs.existsSync(dest)) {
    if (fs.lstatSync(dest).isSymbolicLink()) throw Error('Reference directory must not be a link.');
    checkAssets(readAssets(dest),referenceHashes);
    console.log('Existing local UI verified. No download required.');
    return;
  }
  const work=fs.mkdtempSync(path.join(root,'.reference-'));
  try {
    const archive=args.length?path.resolve(args[1]):path.join(work,'usage-monitor.zip');
    if (!args.length) {
      console.log('Downloading the pinned upstream UI: '+url);
      execFileSync('curl.exe',['--disable','-fLsS','--proto','=https','--proto-redir','=https',
        '--max-time','120','--retry','1','--max-filesize','3000000','-o',archive,url],{
        windowsHide:true,timeout:260000,stdio:['ignore','ignore','inherit']
      });
    }
    extract(archive,work);
    const delta=JSON.parse(fs.readFileSync(path.join(root,'ui-delta.json'),'utf8'));
    const assets=assemble(readAssets(work),delta);
    const prepared=path.join(work,'prepared');
    fs.mkdirSync(prepared);
    for (const [name,body] of Object.entries(assets)) fs.writeFileSync(path.join(prepared,name),body,{flag:'wx'});
    checkAssets(readAssets(prepared),referenceHashes);
    fs.renameSync(prepared,dest);
    console.log('Verified archive, three input files and assembled UI. Next: node install.mjs --check');
  } finally { fs.rmSync(work,{force:true,recursive:true}); }
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {main();}
  catch (error) {
    console.error('UI preparation failed: '+error.message);
    console.error('Offline alternative: node prepare-ui.mjs --zip "<path to usage-monitor.zip>"');
    process.exitCode=1;
  }
}
