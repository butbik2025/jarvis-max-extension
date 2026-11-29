import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink}from'node:fs/promises';
import{tmpdir}from'node:os';
import{join}from'node:path';
import{imageSnapshot,collectImages}from'../lib/output-images.mjs';
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(16)]);
async function fixture(t){const home=await mkdtemp(join(tmpdir(),'output-images-'));t.after(()=>rm(home,{recursive:true,force:true}));const config={home,workspace:join(home,'workspace')};const dir=join(home,'.codex','generated_images');await mkdir(dir,{recursive:true});return{config,dir};}
test('new generated images attach without a path in AI text; old ones require an explicit link',async t=>{
  const{config,dir}=await fixture(t);const old=join(dir,'old.png');await writeFile(old,png);
  const before=await imageSnapshot(config);const fresh=join(dir,'new.png');await writeFile(fresh,png);
  let result=await collectImages(config,'Готово',before);assert.deepEqual(result.images.map(i=>i.name),['new.png']);
  result=await collectImages(config,`Вот [рисунок](${old}) и ![копия](${old})`,await imageSnapshot(config));
  assert.equal(result.images.length,1);assert.ok(!result.text.includes(old));assert.deepEqual(result.images[0].bytes,png);
});
test('arbitrary files, traversal, missing and non-image files never upload',async t=>{
  const{config,dir}=await fixture(t);const secret=join(config.home,'auth.json');await writeFile(secret,'private');
  const fake=join(dir,'fake.png');await writeFile(fake,'not really an image');
  const answer=`[secret](${secret}) [escape](${join(dir,'..','..','..','auth.json')}) [fake](${fake}) [missing](${join(dir,'missing.png')})`;
  const result=await collectImages(config,answer,await imageSnapshot(config));
  assert.equal(result.images.length,0);assert.ok(result.rejected);assert.ok(!result.text.includes(config.home));
});
test('image selection is capped at four per response',async t=>{
  const{config,dir}=await fixture(t);const before=await imageSnapshot(config);
  for(let i=0;i<6;i++)await writeFile(join(dir,i+'.png'),png);
  assert.equal((await collectImages(config,'done',before)).images.length,4);
});
test('symlink cannot export an image outside the allowed roots',{skip:process.platform==='win32'},async t=>{
  const{config,dir}=await fixture(t);const privateImage=join(config.home,'private.png');await writeFile(privateImage,png);
  const link=join(dir,'linked.png');await symlink(privateImage,link);
  const result=await collectImages(config,`[picture](${link})`,await imageSnapshot(config));
  assert.equal(result.images.length,0);assert.ok(result.rejected);
});
