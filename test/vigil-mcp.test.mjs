import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMcpHandler, TOOLS } from '../mcp/vigil-mcp.mjs';

test('MCP tools use local channels, enforce bounds, and protect journal text and token', async t => {
  const token = 'private-test-token'; const dir = await fs.mkdtemp(path.join(os.tmpdir(),'vigil-mcp-')); const tokenPath = path.join(dir,'token'); await fs.writeFile(tokenPath,token);
  const calls = []; const responses = {
    '/api/renderer/tracker-status': {connected:true}, '/api/capture/status': {available:true}, '/api/storage/info': {count:1}, '/api/models/config': {mode:'api', api_key:token, api_provider:'openai'},
    '/api/renderer/day': { totals:{activeMs:1}, categories:[], targets:[], cards:[{startedAt:1,endedAt:2,activeMs:1,applicationId:'Editor',category:'work',windows:[{app:'Editor',title:'private title',domain:'example.com'}],evidenceIds:['/screens/secret']}] },
    '/api/renderer/period': {days:[],totals:{}}, '/api/categories/list': {categories:[]}, '/api/rules/list': [], '/api/checkins/list': {checkins:[]},
    '/api/journal/templates': {templates:[{id:'daily',fields:[{id:'memo',type:'textarea'},{id:'score',type:'number'}]}]},
    '/api/journal/list': {entries:[{day:'2026-12-03',template_id:'daily',wins:'private words',values:{memo:'private memo',score:3,unknown:'private unknown'}}]},
  };
  const server = http.createServer((req,res) => { assert.equal(req.headers['x-vigil-token'],token); assert.equal(req.headers.origin,`http://vigil.localhost:${server.address().port}`); let body=''; req.on('data',c=>body+=c); req.on('end',()=>{calls.push([req.url,JSON.parse(body)]); res.setHeader('content-type','application/json'); res.end(JSON.stringify({ok:true,value:responses[req.url]}));}); });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(async()=>{server.close(); await fs.rm(dir,{recursive:true,force:true});});
  const env={VIGIL_APP_URL:`http://127.0.0.1:${server.address().port}`,VIGIL_TOKEN_PATH:tokenPath}; const handle=createMcpHandler({env});
  const request=(method,params)=>handle({jsonrpc:'2.0',id:1,method,params});
  assert.equal((await request('initialize',{protocolVersion:'2025-03-26'})).result.protocolVersion,'2025-03-26'); assert.equal((await request('tools/list')).result.tools.length,6); assert.equal(await handle({jsonrpc:'2.0',method:'notifications/initialized'}),null);
  const call=async(name,args={})=>{const r=await request('tools/call',{name,arguments:args}); assert.ok(!r.result.isError); assert.ok(!JSON.stringify(r).includes(token)); return JSON.parse(r.result.content[0].text);};
  for(const name of TOOLS.map(t=>t.name).filter(n=>!['vigil_period_summary','vigil_journal_and_habits'].includes(n))) await call(name);
  await call('vigil_period_summary',{period:'week',anchor:'2026-12-03'});
  const summary=await call('vigil_day_summary',{day:'2026-12-03'}); assert.ok(!JSON.stringify(summary).includes('private title')); assert.ok(!JSON.stringify(summary).includes('/screens/'));
  assert.equal((await call('vigil_day_summary',{day:'2026-12-03',include_titles:true})).cards[0].titles[0],'private title');
  await call('vigil_checkins',{from:'2026-12-01',to:'2026-12-03',limit:500}); assert.equal(calls.findLast(c=>c[0]==='/api/checkins/list')[1].limit,100);
  const journal=await call('vigil_journal_and_habits',{day:'2026-12-03',days:90}); assert.equal(journal.textRedacted,true); assert.deepEqual(journal.entries[0].values,{score:3}); assert.ok(!JSON.stringify(journal).includes('private words'));
  const open=createMcpHandler({env:{...env,VIGIL_MCP_ALLOW_JOURNAL_TEXT:'1'}}); const result=await open({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'vigil_journal_and_habits',arguments:{day:'2026-12-03'}}}); assert.match(JSON.stringify(result),/private memo/);
  assert.equal((await request('tools/call',{name:'vigil_day_summary',arguments:{day:'2026-02-30'}})).result.isError,true);
  assert.throws(()=>createMcpHandler({env:{VIGIL_APP_URL:'http://example.com/'}}));
});
