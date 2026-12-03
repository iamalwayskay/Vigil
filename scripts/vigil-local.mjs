#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export function parseArgs(argv, env = process.env) {
  let port = env.VIGIL_APP_PORT ?? '5610', dataDir = env.VIGIL_DATA_DIR, build = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--build') build = true;
    else if (arg === '--port' || arg === '--data-dir') { if (!argv[i+1] || argv[i+1].startsWith('--')) throw new Error(`Missing value for ${arg}`); if (arg === '--port') port = argv[++i]; else dataDir = argv[++i]; }
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!/^\d+$/.test(String(port)) || Number(port) < 1 || Number(port) > 65535) throw new Error('Port must be between 1 and 65535');
  if (dataDir !== undefined && (!dataDir || !path.isAbsolute(dataDir))) throw new Error('Data directory must be an absolute path');
  return {port:Number(port), dataDir, build};
}
export function runtimePaths(runtime) {
  if (!path.isAbsolute(runtime) || !/^\/[A-Za-z0-9_./+-]+$/.test(runtime) || path.resolve(runtime) !== runtime) throw new Error('Runtime directory must be a normalized absolute path without spaces');
  const socket = path.join(runtime,'vigil','tracker.sock');
  if (Buffer.byteLength(socket) >= 108) throw new Error('Runtime directory path is too long for the tracker socket');
  return {runtime, socket};
}
export function findTracker(base = root, platform = process.platform) {
  return ['release','debug'].map(kind => path.join(base,'trackerd','target',kind,platform === 'win32' ? 'trackerd.exe' : 'trackerd')).find(file => { try { fs.accessSync(file,platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK); return true; } catch { return false; } }) ?? null;
}
export function launchPlan(platform = process.platform, env = process.env) {
  const tcp = platform === 'win32' || (platform === 'darwin' && !path.isAbsolute(env.XDG_RUNTIME_DIR ?? ''));
  const rawPort = env.VIGIL_TRACKER_PORT || '5600';
  if (tcp && (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535)) throw new Error('Tracker port must be between 1 and 65535');
  return { tcp, trackerPort: Number(rawPort), pnpm: platform === 'win32' ? 'pnpm.cmd' : 'pnpm' };
}
export const missingTrackerMessage = 'Tracker binary is missing. Build it with: CARGO_BUILD_JOBS=2 ionice -c3 cargo build --manifest-path trackerd/Cargo.toml --locked --release';
function run(command, args, options = {}) { return new Promise((resolve,reject) => { const child = spawn(command,args,{cwd:root,stdio:'inherit',...options}); child.once('error',reject); child.once('exit',(code,signal)=> code === 0 ? resolve() : reject(new Error(`${command} failed (${signal ?? code})`))); }); }
async function waitForSocket(socket, child) {
  for (let i=0;i<100;i++) { if (child.exitCode !== null || child.signalCode !== null) throw new Error('Tracker exited before its socket was ready'); try { if ((await fsp.lstat(socket)).isSocket()) return; } catch (error) { if (error.code !== 'ENOENT') throw error; } await new Promise(resolve=>setTimeout(resolve,100)); }
  throw new Error('Tracker socket did not become ready');
}
async function waitForTcp(port, child) {
  for (let i=0;i<100;i++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Tracker exited before TCP was ready');
    const ready = await new Promise(resolve => { const socket = net.createConnection({host:'127.0.0.1',port}); socket.once('connect',()=>{socket.destroy();resolve(true);}); socket.once('error',()=>resolve(false)); socket.setTimeout(100,()=>{socket.destroy();resolve(false);}); });
    if (ready) return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('Tracker TCP port did not become ready');
}
async function main() {
  const options = parseArgs(process.argv.slice(2));
  const plan = launchPlan();
  let tracker = findTracker();
  if (!tracker && !options.build) throw new Error(missingTrackerMessage);
  if (!tracker) { const args = ['build','--manifest-path','trackerd/Cargo.toml','--locked','--release']; await run(process.platform === 'linux' ? 'ionice' : 'cargo',process.platform === 'linux' ? ['-c3','cargo',...args] : args,{env:{...process.env,CARGO_BUILD_JOBS:'2'}}); tracker = findTracker(); if (!tracker) throw new Error(missingTrackerMessage); }
  if (!fs.existsSync(path.join(root,'renderer/dist/index.html'))) await run(plan.pnpm,['renderer:build'],{shell:process.platform === 'win32'});
  const temporary = !plan.tcp && !path.isAbsolute(process.env.XDG_RUNTIME_DIR ?? '');
  const runtime = plan.tcp ? null : temporary ? await fsp.mkdtemp(path.join(os.tmpdir(),'vigil-')) : process.env.XDG_RUNTIME_DIR;
  const paths = plan.tcp ? null : runtimePaths(runtime); let trackerChild, appChild, socketIdentity, stopping = false;
  const cleanup = async () => {
    if (stopping) return; stopping = true;
    for (const child of [appChild,trackerChild]) if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await Promise.all([appChild,trackerChild].filter(Boolean).map(child => child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise(resolve=>{const timer=setTimeout(()=>{child.kill('SIGKILL'); resolve();},3000); child.once('exit',()=>{clearTimeout(timer);resolve();});})));
    if (socketIdentity) { try { const current = await fsp.lstat(paths.socket); if (current.ino === socketIdentity.ino && current.dev === socketIdentity.dev) await fsp.unlink(paths.socket); } catch {} }
    if (temporary) await fsp.rm(runtime,{recursive:true,force:true});
  };
  const stop = signal => { void cleanup().then(()=>process.exit(signal === 'SIGINT' ? 130 : 143)); };
  process.once('SIGINT',stop); process.once('SIGTERM',stop);
  try {
    if (paths) {
      await fsp.mkdir(path.dirname(paths.socket),{recursive:true,mode:0o700});
      try { await fsp.lstat(paths.socket); throw new Error('Tracker socket already exists; stop the existing tracker before launching'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    } else {
      await new Promise((resolve,reject) => { const server = net.createServer(); server.once('error',reject); server.listen(plan.trackerPort,'127.0.0.1',()=>server.close(resolve)); });
    }
    const env = {...process.env, VIGIL_APP_PORT:String(options.port), ...(options.dataDir ? {VIGIL_DATA_DIR:options.dataDir} : {})};
    if (paths) { env.XDG_RUNTIME_DIR = runtime; env.VIGIL_TRACKER_SOCKET = paths.socket; delete env.VIGIL_TRACKER_URL; }
    else { delete env.VIGIL_TRACKER_SOCKET; env.VIGIL_TRACKER_PORT = String(plan.trackerPort); env.VIGIL_TRACKER_URL = `http://127.0.0.1:${plan.trackerPort}/`; }
    delete env.LISTEN_PID; delete env.LISTEN_FDS;
    trackerChild = spawn(tracker,['serve'],{cwd:root,env,stdio:'inherit'}); trackerChild.on('error',()=>{});
    if (paths) { await waitForSocket(paths.socket,trackerChild); socketIdentity = await fsp.lstat(paths.socket); }
    else await waitForTcp(plan.trackerPort,trackerChild);
    appChild = spawn(process.execPath,[path.join(root,'app-server/server.mjs')],{cwd:root,env,stdio:['ignore','pipe','inherit']});
    await new Promise((resolve,reject)=>{ let buffer=''; const timer=setTimeout(()=>reject(new Error('Dashboard did not become ready')),10000); appChild.once('error',reject); appChild.once('exit',()=>reject(new Error('Dashboard exited before it was ready'))); appChild.stdout.on('data',chunk=>{process.stdout.write(chunk); buffer+=chunk; if (buffer.includes('[vigil-app] listening')) {clearTimeout(timer);resolve();}}); });
    console.log(`Vigil dashboard ready at http://127.0.0.1:${options.port}/`); if (options.port === 5610) console.log('http://vigil.localhost:5610/');
    await new Promise(resolve=>{ for (const child of [trackerChild,appChild]) child.once('exit',resolve); });
    if (!stopping) throw new Error('A Vigil process exited');
  } finally { await cleanup(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error=>{console.error(error.message); process.exitCode=1;});
