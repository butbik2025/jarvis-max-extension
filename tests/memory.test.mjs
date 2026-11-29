import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SharedMemory} from '../lib/memory.mjs';

test('explicit notes survive media bursts and legacy note migration without rewriting originals',async t=>{
  const root=await mkdtemp(join(tmpdir(),'max-pinned-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'memory/max'),{recursive:true});
  await writeFile(join(root,'SOUL.md'),'IDENTITY-MUST-STAY');
  const old=join(root,'memory/max/2026-01-01-legacy.md');
  const oldText='# MAX memory\nChat: 1\nAuthor: Owner\n\nUser:\nLEGACY-PIN-7391\n\nAssistant:\n\n';
  await writeFile(old,oldText);
  const m=new SharedMemory(root);await m.init();
  await m.remember({chat:'2',actor:{id:'7'},text:'EXPLICIT-ORCHID-8542'});
  await m.remember({chat:'2',actor:{id:'7'},text:'Какой код на изображении?',answer:'Код изображения VISION-6432'});
  for(let i=0;i<30;i++)await m.remember({chat:'3',actor:{id:'7'},text:'media '+i,answer:'processed '+('x'.repeat(3000))});
  const c=await m.context();
  assert.ok(c.includes('LEGACY-PIN-7391'));assert.ok(c.includes('EXPLICIT-ORCHID-8542'));assert.ok(c.includes('IDENTITY-MUST-STAY'));
  assert.equal(await readFile(old,'utf8'),oldText);assert.ok(c.length<=45000);
  await m.init();assert.ok((await m.context()).includes('LEGACY-PIN-7391'));
  assert.ok((await m.context({query:'Назови код изображения'})).includes('VISION-6432'));
});
