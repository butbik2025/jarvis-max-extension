import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createRuntime, transcribe, splitText } from '../lib/runtime.mjs';
import { loadConfig } from '../lib/config.mjs';
import { runAgent, cliEnvironment } from '../lib/agent.mjs';
import { MaxApi, parseMaxJson } from '../lib/max-api.mjs';
import { MaxInbox } from '../lib/max-inbox.mjs';

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'jarvis-max-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const home=join(root,'jarvis'),workspace=join(home,'workspace'),state=join(home,'.jarvis-max');
  await mkdir(workspace,{recursive:true});
  await mkdir(join(home,'.agent'),{recursive:true});
  await writeFile(join(workspace,'MEMORY.md'),'Existing Jarvis shared memory: BLUE-ORCHID');
  await writeFile(join(workspace,'SOUL.md'),'Existing identity');
  const originals={'state.json':'telegram state','owner.json':'telegram owner','sessions.json':'telegram sessions','memory.db':'telegram database'};
  for(const [name,data] of Object.entries(originals))await writeFile(join(home,'.agent',name),data);
  const config={token:'123456789:fixture-token-not-real',adminId:'7',home,workspace,state,groups:['-99','-100'],provider:'claude',tools:'Read,Glob,Grep',mode:'polling'};
  const env={MAX_BOT_TOKEN:config.token,MAX_ADMIN_ID:'7',JARVIS_HOME:home,MAX_STATE_DIR:state,MAX_UPDATES_MODE:'polling'};
  const sent=[],prompts=[],downloads=[];
  const api={request:async(method,path,opts={})=>{
    if(path==='/me')return{user_id:111,first_name:'Jarvis'};
    if(path==='/subscriptions')return{subscriptions:[]};
    if(method==='POST'&&path==='/messages'){sent.push({chat:String(opts.query.chat_id),text:opts.body.text});return{message:{body:{mid:'answer.'+sent.length,text:opts.body.text}}};}
    throw new Error('Unexpected API request '+method+' '+path);
  },download:async(ref,path,options)=>{downloads.push({ref,path,options});await writeFile(path,'fixture attachment');return{bytes:18};}};
  const agent=async(c,p)=>{prompts.push(JSON.parse(p.slice(p.indexOf('{'))));return 'Shared answer BLUE-ORCHID';};
  return{root,home,workspace,state,config,env,sent,prompts,downloads,api,agent,originals};
}
const event=(mid,text,{actor='7',chat='70',type='dialog',attachments}={})=>({update_type:'message_created',timestamp:1800000000000,
  message:{sender:{user_id:actor,first_name:'User '+actor},recipient:{chat_id:chat,chat_type:type},body:{mid,text,...(attachments?{attachments}:{})}}});
async function settle(bot){for(let n=0;n<400;n++){if(!bot.busy)return;await new Promise(r=>setTimeout(r,5));}throw new Error('handler did not settle');}
async function deliver(bot,e){await bot.accept(e);await settle(bot);}

test('long Unicode answers fit MAX limits without breaking surrogate pairs',()=>{
  const text='🙂'.repeat(5000)+'конец';const chunks=splitText(text);
  assert.equal(chunks.join(''),text);assert.ok(chunks.every(p=>p.length<=3500));
  assert.ok(chunks.every(p=>!/[\uD800-\uDBFF]$/.test(p)));
});

test('actual private/group routing, individual start registration, shared memory and Telegram immutability',async t=>{
  const f=await fixture(t),r=await createRuntime(f.config,f);t.after(()=>r.stop());
  await deliver(r.bot,event('stranger','private intrusion',{actor:'8'}));
  await deliver(r.bot,event('unknown','/start',{actor:'8',chat:'-101',type:'chat'}));
  await deliver(r.bot,event('unregistered','group intrusion',{actor:'8',chat:'-99',type:'chat'}));
  assert.equal(f.sent.length,0);assert.equal(f.prompts.length,0);
  await deliver(r.bot,event('start8','/start',{actor:'8',chat:'-99',type:'chat'}));
  await deliver(r.bot,event('start9','/start',{actor:'9',chat:'-100',type:'chat'}));
  assert.ok(r.bot.groups.registered('-99','8'));assert.ok(!r.bot.groups.registered('-99','9'));
  await deliver(r.bot,event('remember','/remember TEAM-CONTEXT-PURPLE',{actor:'8',chat:'-99',type:'chat'}));
  await deliver(r.bot,event('private','Recall the team note'));
  await deliver(r.bot,event('group2','Recall the same note',{actor:'9',chat:'-100',type:'chat'}));
  assert.equal(f.prompts.length,2);
  assert.ok(f.prompts.every(p=>p.memory.includes('BLUE-ORCHID')&&p.memory.includes('TEAM-CONTEXT-PURPLE')));
  assert.equal(f.prompts[1].author.id,'9');
  assert.deepEqual(f.sent.filter(s=>s.text==='Shared answer BLUE-ORCHID').map(s=>s.chat),['70','-100']);
  await deliver(r.bot,event('group2','Recall the same note',{actor:'9',chat:'-100',type:'chat'}));
  assert.equal(f.prompts.length,2,'duplicate webhook must not rerun AI');
  for(const[name,data]of Object.entries(f.originals))assert.equal(await readFile(join(f.home,'.agent',name),'utf8'),data);
  assert.equal(await readFile(join(f.workspace,'MEMORY.md'),'utf8'),'Existing Jarvis shared memory: BLUE-ORCHID');
  await r.stop();
  const restarted=await createRuntime(f.config,f);t.after(()=>restarted.stop());
  assert.equal(restarted.bot.ownerChatId,'70');assert.ok(restarted.bot.groups.registered('-99','8'));
  await deliver(restarted.bot,event('after-restart','Continue',{actor:'9',chat:'-100',type:'chat'}));
  assert.equal(f.prompts.at(-1).recentConversation.length,1);
});

test('second group participant shares memory but cannot inherit owner or another bot privileges',async t=>{
  const f=await fixture(t),r=await createRuntime(f.config,f);t.after(()=>r.stop());
  await deliver(r.bot,event('owner-start','/start'));
  await deliver(r.bot,event('first-start','/start',{actor:'8',chat:'-99',type:'chat'}));
  const second=(id,text,options={})=>event(id,text,{actor:'9',chat:'-99',type:'chat',...options});
  const before=f.sent.length;
  await deliver(r.bot,second('pre-start','/remember FORBIDDEN-BEFORE-START'));
  await deliver(r.bot,second('other-bot','/start@another_bot'));
  await deliver(r.bot,second('bad-id','/start',{actor:'undefined'}));
  const botStart=second('bot-start','/start');botStart.message.sender.is_bot=true;
  await deliver(r.bot,botStart);
  assert.equal(f.sent.length,before);assert.ok(!r.bot.groups.registered('-99','9'));
  await deliver(r.bot,second('second-start','/start@nadia'));
  assert.ok(r.bot.groups.registered('-99','9'));
  await deliver(r.bot,second('second-note','/remember SECOND-MEMBER-4826'));
  await deliver(r.bot,event('first-read','Recall shared note',{actor:'8',chat:'-99',type:'chat'}));
  await deliver(r.bot,event('owner-read','Recall shared note'));
  assert.ok(f.prompts.every(p=>p.memory.includes('SECOND-MEMBER-4826')));
  assert.ok(f.prompts.every(p=>!p.memory.includes('FORBIDDEN-BEFORE-START')));
  const count=f.prompts.length;
  for(const cmd of ['/settings','/pause','/resume','/inbox retry x','/exec echo x','/secret','/logout'])
    await deliver(r.bot,second('denied-'+cmd,cmd));
  assert.equal(f.prompts.length,count);
  assert.ok(f.sent.at(-1).text.includes('Настройки'));
  await deliver(r.bot,second('stranger-dm','/start',{chat:'90',type:'dialog'}));
  await deliver(r.bot,second('other-group','/remember CROSS-GROUP',{chat:'-100'}));
  await deliver(r.bot,second('not-allowed','/start',{chat:'-101'}));
  assert.equal(f.prompts.length,count);assert.equal(r.bot.ownerChatId,'70');
  assert.ok(!r.bot.groups.registered('-100','9'));
  await assert.rejects(r.bot.api.sendMessage('90','private leak'));
  await assert.rejects(r.bot.api.sendMessage('-101','group leak'));
  const callback=second('settings-button','');callback.update_type='message_callback';
  callback.callback={user:{user_id:'9',first_name:'Second'},callback_id:'cb',payload:'settings'};
  let callbackAnswer;const request=f.api.request;
  f.api.request=async(method,path,opts)=>path==='/answers'?(callbackAnswer=opts.body.notification,{}):request(method,path,opts);
  await deliver(r.bot,callback);assert.match(callbackAnswer,/владельцу/);
  assert.equal(f.prompts.length,count);
  await r.stop();const restarted=await createRuntime(f.config,f);t.after(()=>restarted.stop());
  assert.ok(restarted.bot.groups.registered('-99','9'));
  await deliver(restarted.bot,second('second-after-restart','Recall the shared note'));
  assert.equal(f.prompts.at(-1).author.id,'9');
  assert.ok(f.prompts.at(-1).memory.includes('SECOND-MEMBER-4826'));
});

test('voice is automatically transcribed, image/file/video paths are supplied safely, limits enforced',async t=>{
  const f=await fixture(t);f.config.asr='https://example.test/transcriptions';let speech=0;
  const r=await createRuntime(f.config,{...f,asr:async()=>{speech++;return 'LONG VOICE END-MARKER';}});t.after(()=>r.stop());
  await deliver(r.bot,event('voice','',{attachments:[{type:'audio',payload:{url:'https://media.test/a'},filename:'../../voice.ogg'}]}));
  assert.equal(speech,1);assert.ok(f.prompts[0].currentMessage.includes('END-MARKER'));
  for(const type of ['image','file','video'])await deliver(r.bot,event(type,'caption',{attachments:[{type,filename:'../../untrusted.pdf',payload:{url:'https://media.test/file'}}]}));
  assert.equal(f.prompts.length,4);assert.equal(f.downloads.length,4);
  assert.ok(f.downloads.every(d=>d.path.startsWith(join(f.state,'media'))&&d.options.maxBytes===50*1024*1024));
  assert.ok(f.prompts.at(-1).currentMessage.includes('video'));
  await deliver(r.bot,event('huge','',{attachments:[{type:'file',size:50*1024*1024+1,payload:{url:'https://media.test/large'}}]}));
  assert.equal(f.downloads.length,4);assert.match(f.sent.at(-1).text,/50/);
  f.config.asr=undefined;
  await deliver(r.bot,event('no-asr','',{attachments:[{type:'audio',payload:{url:'https://media.test/a'}}]}));
  assert.match(f.sent.at(-1).text,/MAX_ASR_URL/);assert.equal(speech,1);
  await deliver(r.bot,event('circle',''));
  assert.match(f.sent.at(-1).text,/видеокружок/);
});

test('failed AI is parked and never automatically re-executed, operator retry requires acknowledgement',async t=>{
  const f=await fixture(t);let calls=0;
  const r=await createRuntime(f.config,{...f,agent:async()=>{calls++;throw new Error('AI_TIMEOUT');}});t.after(()=>r.stop());
  const e=event('failed','run action');await deliver(r.bot,e);
  const [record]=await r.bot.parked();assert.equal(record.state,'failed');
  await deliver(r.bot,e);await r.bot.drain();assert.equal(calls,1);
  await assert.rejects(r.bot.inbox.recover(record.key,{action:'retry'}),/acknowledgement/);
  await r.bot.inbox.recover(record.key,{action:'discard'});
  assert.equal((await r.bot.parked()).length,0);
});

test('MAX forwarding comment joins adjacent media without an extra AI call or losing durable events',async t=>{
  const f=await fixture(t);f.config.asr='https://example.test/asr';
  const r=await createRuntime(f.config,{...f,asr:async()=> 'Spoken number 8451'});t.after(()=>r.stop());
  await Promise.all([
    r.bot.accept(event('comment','Расшифруй аудио и назови число')),
    r.bot.accept(event('forward','',{attachments:[{type:'audio',payload:{url:'https://media.test/audio'}}]})),
  ]);
  await settle(r.bot);await r.bot.drain();await settle(r.bot);
  assert.equal(f.prompts.length,1);
  assert.match(f.prompts[0].currentMessage,/Расшифруй аудио/);
  assert.match(f.prompts[0].currentMessage,/8451/);
  assert.equal((await r.bot.inbox.records(['pending','processing','failed'])).length,0);
});

test('group comments never join media sent by another participant',async t=>{
  const f=await fixture(t);f.config.asr='https://example.test/asr';
  const r=await createRuntime(f.config,{...f,asr:async()=> 'Audio from actor 9'});t.after(()=>r.stop());
  await deliver(r.bot,event('start8','/start',{actor:'8',chat:'-99',type:'chat'}));
  await deliver(r.bot,event('start9','/start',{actor:'9',chat:'-99',type:'chat'}));
  await Promise.all([
    r.bot.accept(event('comment8','Расшифруй аудио ONLY-ACTOR-8',{actor:'8',chat:'-99',type:'chat'})),
    r.bot.accept(event('audio9','',{actor:'9',chat:'-99',type:'chat',attachments:[{type:'audio',payload:{url:'https://media.test/audio'}}]})),
  ]);
  await settle(r.bot);await r.bot.drain();await settle(r.bot);
  assert.equal(f.prompts.length,2);
  assert.equal(f.prompts[0].author.id,'8');assert.equal(f.prompts[1].author.id,'9');
  assert.ok(!f.prompts[1].currentMessage.includes('ONLY-ACTOR-8'));
});

test('generated image is uploaded through runtime to the originating group, not owner DM',async t=>{
  const f=await fixture(t);let uploaded=0;
  f.api.upload=async(type,input)=>{assert.equal(type,'image');assert.ok((await input.toRaw()).length>12);uploaded++;return{type:'image',payload:{token:'image-token'}};};
  f.api.sendAttachment=async(chat,attachment,body)=>f.api.request('POST','/messages',{query:{chat_id:chat},body:{...body,attachments:[attachment]}});
  const r=await createRuntime(f.config,{...f,agent:async()=>{
    const dir=join(f.home,'.codex','generated_images');await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'drawing.png'),Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(16)]));return 'Рисунок готов.';
  }});t.after(()=>r.stop());
  await deliver(r.bot,event('start-images','/start',{actor:'8',chat:'-99',type:'chat'}));
  await deliver(r.bot,event('draw','Нарисуй схему',{actor:'8',chat:'-99',type:'chat'}));
  assert.equal(uploaded,1);assert.equal(f.sent.at(-1).chat,'-99');
  assert.equal((await r.bot.inbox.records(['pending','processing','failed'])).length,0);
});

test('configuration rejects state aliasing Telegram, secret dirs, invalid IDs and production polling',async t=>{
  const f=await fixture(t);
  assert.equal((await loadConfig(f.env)).workspace,await (await import('node:fs/promises')).realpath(f.workspace));
  for(const state of [f.home,join(f.home,'.agent'),join(f.workspace,'max-state'),join(f.home,'.codex')])
    await assert.rejects(loadConfig({...f.env,MAX_STATE_DIR:state}));
  await assert.rejects(loadConfig({...f.env,MAX_ADMIN_ID:'bad'}));
  await assert.rejects(loadConfig({...f.env,NODE_ENV:'production'}));
  await assert.rejects(loadConfig({...f.env,MAX_ASR_URL:'http://remote.test/asr'}));
  await assert.rejects(loadConfig({...f.env,MAX_GROUP_CHAT_IDS:'-1,not-a-number'}));
  assert.equal((await loadConfig({...f.env,MAX_WEBHOOK_URL:'https://example.test/jarvis-lab/webhook'})).webhookUrl,'https://example.test/jarvis-lab/webhook');
  await assert.rejects(loadConfig({...f.env,MAX_WEBHOOK_URL:'https://user:secret@example.test/path'}));
  await assert.rejects(loadConfig({...f.env,MAX_WEBHOOK_URL:'https://example.test/path?token=secret'}));
});

test('state identity cannot be reused for a different bot, owner or workspace',async t=>{
  const f=await fixture(t),r=await createRuntime(f.config,f);await r.stop();
  await assert.rejects(createRuntime({...f.config,adminId:'8'},f),/another bot/);
});

test('CLI subprocess protocol: stdin prompt, correct provider result, no channel token leakage',async t=>{
  const f=await fixture(t);
  const env=cliEnvironment(f.home,{PATH:process.env.PATH,MAX_BOT_TOKEN:'never',BOT_TOKEN:'never',MAX_ASR_TOKEN:'never',HOME:'wrong'});
  assert.equal(env.HOME,f.home);assert.equal(env.MAX_BOT_TOKEN,undefined);assert.equal(env.BOT_TOKEN,undefined);
  let observed;
  const spawnImpl=(command,args,options)=>{
    observed={command,args,options};
    return spawn(process.execPath,['-e',`let p='';process.stdin.on('data',c=>p+=c);process.stdin.on('end',()=>console.log(JSON.stringify({result:p,is_error:false})));`],options);
  };
  assert.equal(await runAgent(f.config,'secret prompt',{spawnImpl}),'secret prompt');
  assert.equal(observed.command,'claude');assert.ok(!observed.args.includes('secret prompt'));
  assert.equal(observed.options.cwd,f.workspace);assert.ok(!('MAX_BOT_TOKEN'in observed.options.env));
  const codexSpawn=(command,args,options)=>spawn(process.execPath,['-e',`process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'codex answer'}})));`],options);
  assert.equal(await runAgent({...f.config,provider:'codex'},'prompt',{spawnImpl:codexSpawn}),'codex answer');
  const hanging=(command,args,options)=>spawn(process.execPath,['-e','setInterval(()=>{},1000)'],options);
  await assert.rejects(runAgent(f.config,'prompt',{spawnImpl:hanging,timeoutMs:40}),/AI_TIMEOUT/);
});

test('ASR request is bounded, authenticated separately, and requires actual speech text',async t=>{
  const f=await fixture(t),path=join(f.root,'voice.ogg');await writeFile(path,'OggSfixture');
  let seen;
  const text=await transcribe(path,{asr:'https://example.test/asr',asrToken:'asr-secret'},async(url,options)=>{seen={url,options};return new Response(JSON.stringify({text:'speech end'}));});
  assert.equal(text,'speech end');assert.equal(seen.options.headers.Authorization,'Bearer asr-secret');assert.equal(seen.options.redirect,'error');
  await assert.rejects(transcribe(path,{asr:'https://example.test/asr'},async()=>new Response('{}')),/ASR_EMPTY/);
});

test('MAX int64 decoding, refreshed media reference, bounded download and ambiguous delivery',async t=>{
  assert.equal(parseMaxJson('{"chat_id":-9223372036854775807}').chat_id,'-9223372036854775807');
  const f=await fixture(t);let requests=[];
  const api=new MaxApi('test-token',{wait:async()=>{},fetch:async(url,options)=>{
    requests.push({url:String(url),options});
    if(String(url).includes('/messages/mid'))return new Response(JSON.stringify({body:{attachments:[{type:'file',payload:{url:'https://media.test/fresh'}}]}}));
    return new Response('too large for quota');
  }});
  await assert.rejects(api.download(JSON.stringify({messageId:'mid',index:0,type:'file'}),join(f.root,'large.bin'),{maxBytes:3}),/FILE_TOO_LARGE/);
  assert.equal(requests[0].options.headers.Authorization,'test-token');assert.equal(requests[1].options.headers,undefined);
  assert.deepEqual((await readdir(f.root)).sort(),['jarvis']);
  const broken=new MaxApi('test-token',{wait:async()=>{},fetch:async()=>{throw new Error('contains secret');}});
  await assert.rejects(broken.request('POST','/messages'),e=>e.ambiguous&&!e.message.includes('test-token'));
});
