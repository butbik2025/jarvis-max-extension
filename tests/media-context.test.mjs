import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { textPreview } from '../lib/media-context.mjs';

test('50 MiB text exposes actual edge markers and exact size without pretending to read the middle',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'max-preview-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'large.txt'),bytes=50*1024*1024;
  const body=Buffer.alloc(bytes,120);body.write('BEGIN: CRIMSON-572');Buffer.from('END: JADE-918').copy(body,bytes-13);
  await writeFile(path,body);
  const result=await textPreview(path);
  assert.equal(result.bytes,bytes);assert.equal(result.complete,false);
  assert.ok(result.head.includes('CRIMSON-572'));assert.ok(result.tail.includes('JADE-918'));
  assert.ok(JSON.stringify(result).length<34000);assert.equal(result.omittedBytes,bytes-32768);
});
test('small UTF-8 content stays complete; binary and unsupported formats are not passed as text',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'max-preview-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'small.txt');await writeFile(path,'Точная строка 🙂');
  assert.equal((await textPreview(path)).text,'Точная строка 🙂');assert.equal((await textPreview(path)).complete,true);
  await writeFile(path,Buffer.from([0,1,2]));assert.equal(await textPreview(path),null);
  assert.equal(await textPreview(join(dir,'unsupported.zip')),null);
});
