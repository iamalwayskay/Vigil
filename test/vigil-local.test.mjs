import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, runtimePaths, findTracker, launchPlan, missingTrackerMessage } from '../scripts/vigil-local.mjs';

test('launcher parses ports, data roots, and build flag strictly', () => {
  assert.deepEqual(parseArgs(['--port','5611','--data-dir','/tmp/data','--build'],{}),{port:5611,dataDir:'/tmp/data',build:true});
  assert.equal(parseArgs([],{VIGIL_APP_PORT:'9000'}).port,9000);
  for (const args of [['--port','0'],['--port','65536'],['--port'],['--data-dir','relative'],['--unknown']]) assert.throws(()=>parseArgs(args,{}));
});
test('launcher socket matches TrackerClient runtime layout and rejects unsafe paths',()=>{
  assert.deepEqual(runtimePaths('/tmp/abc'),{runtime:'/tmp/abc',socket:'/tmp/abc/vigil/tracker.sock'});
  assert.throws(()=>runtimePaths('relative')); assert.throws(()=>runtimePaths('/tmp/a b')); assert.throws(()=>runtimePaths('/tmp/'+'a'.repeat(100)));
});
test('missing tracker reports the exact build command',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vigil-launch-test-')); t.after(()=>fs.rm(dir,{recursive:true,force:true})); assert.equal(findTracker(dir),null); assert.match(missingTrackerMessage,/cargo build --manifest-path trackerd\/Cargo.toml --locked --release/);
});
test('launcher chooses platform transport, command and binary', async t => {
  assert.deepEqual(launchPlan('win32',{}),{tcp:true,trackerPort:5600,pnpm:'pnpm.cmd'});
  assert.deepEqual(launchPlan('darwin',{VIGIL_TRACKER_PORT:'5601'}),{tcp:true,trackerPort:5601,pnpm:'pnpm'});
  assert.equal(launchPlan('darwin',{XDG_RUNTIME_DIR:'/tmp/private'}).tcp,false);
  assert.equal(launchPlan('linux',{}).tcp,false);
  assert.throws(()=>launchPlan('win32',{VIGIL_TRACKER_PORT:'0'}));
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vigil-launch-test-')); t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  await fs.mkdir(path.join(dir,'trackerd','target','debug'),{recursive:true});
  const binary=path.join(dir,'trackerd','target','debug','trackerd.exe'); await fs.writeFile(binary,'');
  assert.equal(findTracker(dir,'win32'),binary);
});
