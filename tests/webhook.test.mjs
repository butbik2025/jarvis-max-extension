import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request } from 'node:http';
import { MaxBot } from '../lib/max-bot.mjs';
import { MaxInbox } from '../lib/max-inbox.mjs';

const secret='s'.repeat(40);
const e={update_type:'message_created',timestamp:1800000000000,message:{sender:{user_id:7,first_name:'Owner'},recipient:{chat_id:70,chat_type:'dialog'},body:{mid:'webhook.1',text:'Do this once'}}};
test('real HTTP webhook: secret gate, size/JSON gates, durable ACK and concurrent duplicate suppression',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jarvis-http-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  let calls=0,finish;
  const gate=new Promise(r=>{finish=r;});
  const api={request:async()=>({user_id:111,first_name:'Jarvis'})};
  const bot=new MaxBot('123456789:fixture',{max:{api,botId:'111',adminId:'7',stateDir:dir,secret}});
  await bot.init();bot.on('message',async()=>{calls++;await gate;});
  const server=createServer((req,res)=>bot.handleWebhookRequest(req,res));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{finish();await bot.stop();await new Promise(r=>server.close(r));});
  const port=server.address().port;
  const post=(body,key=secret,path='/max/webhook')=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method:'POST',headers:{'X-Max-Bot-Api-Secret':key}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
    req.on('error',reject);req.end(body);
  });
  assert.equal(await post(JSON.stringify(e),'wrong'),403);
  assert.equal(await post('{'),400);
  assert.equal(await post('{}'),400);
  assert.equal(await post('x'.repeat(1024*1024+1)),413);
  assert.equal(await post('{}',secret,'/elsewhere'),404);
  assert.deepEqual(await Promise.all(Array.from({length:6},()=>post(JSON.stringify(e)))),[200,200,200,200,200,200]);
  for(let i=0;calls===0&&i<100;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(calls,1);
  const key=bot.inbox.key(e),record=await bot.inbox.read(key);
  assert.equal(record.state,'processing');assert.equal(record.update.message.body.mid,'webhook.1');
  finish();
  for(let i=0;bot.busy&&i<100;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal((await bot.inbox.read(key)).state,'done');
});

test('restart leaves uncertain processing parked; recovery cannot run without explicit decision',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jarvis-recovery-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const inbox=new MaxInbox(dir);await inbox.init();const {key}=await inbox.enqueue(e);
  await inbox.put(key,{state:'processing',receivedAt:Date.now(),update:e});
  const restarted=new MaxInbox(dir);await restarted.init();
  assert.equal((await restarted.pending()).length,0);
  await assert.rejects(restarted.recover(key,{action:'retry'}));
  await restarted.recover(key,{action:'retry',acknowledgeDuplicateRisk:true});
  assert.equal((await restarted.pending()).length,1);
});
