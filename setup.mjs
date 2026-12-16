// Interactive installation is opt-in. Without --install this only assembles
// local UI resources and validates a staged installation, never the HKCU key.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root=path.dirname(fileURLToPath(import.meta.url));
function run(script,args=[]) {
  const result=spawnSync(process.execPath,[script,...args],{cwd:root,stdio:'inherit',windowsHide:true});
  if (result.error) throw result.error;
  if (result.status!==0) throw new Error(script+' 未通过，已停止。');
}
function main() {
  const opts=process.argv.slice(2);
  const write=opts[0]==='--install';
  if (write || opts[0]==='--check') opts.shift();
  if (opts.length && (opts.length!==2 || opts[0]!=='--zip'||!opts[1])) {
    throw Error('用法：node setup.mjs [--check | --install] [--zip <usage-monitor.zip>]');
  }
  const [major,minor]=process.versions.node.split('.').map(Number);
  if (process.platform!=='win32'||major<24||major===24&&minor<2)
    throw Error('请在 Windows 上安装 Node.js 24.2 或更高版本后重试。');
  let zip=opts.length?path.resolve(opts[1]):'';
  if (!zip && fs.existsSync(path.join(root,'usage-monitor.zip'))) zip=path.join(root,'usage-monitor.zip');
  console.log('[1/3] 装配界面 · '+(zip?'本地上游 ZIP':'优先使用已校验的界面，缺失时从 GitHub 下载'));
  run('prepare-ui.mjs',zip?['--zip',zip]:[]);
  console.log('[2/3] 检查统计、额度、面板和兼容逻辑');
  run('test.mjs');
  console.log('[3/3] '+(write?'安装并注册当前用户登录自启':'仅检查安装副本，不改写登录自启'));
  run('install.mjs',write?[]:['--check']);
  if (write) console.log('已执行安装。运行 node status.mjs 查看连接结果；需通过 Cockpit 启动 Codex 才能挂载顶栏。');
  else console.log('检查通过。要正式安装，请运行 node setup.mjs --install 。');
}
try {main();}
catch (e) {console.error(e.message);process.exitCode=1;}
