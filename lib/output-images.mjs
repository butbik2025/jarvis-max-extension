import { readdir, realpath, open } from 'node:fs/promises';
import { join, basename, relative } from 'node:path';
import { inside } from './config.mjs';

export const imageRoots = c => [join(c.home,'.codex','generated_images'),join(c.home,'.claude','generated_images'),join(c.workspace,'outputs','images')];
export async function imageSnapshot(config) {
  const found=new Map();let visited=0;
  async function walk(path,depth){
    if(depth>4||visited>=1000)return;
    let entries;try{entries=await readdir(path,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return;throw e;}
    for(const entry of entries){if(++visited>1000)break;const p=join(path,entry.name);
      if(entry.isDirectory())await walk(p,depth+1);
      else if(entry.isFile()&&/\.(png|jpe?g|webp)$/i.test(entry.name))found.set(p,true);
    }
  }
  for(const root of imageRoots(config))await walk(root,0);
  return found;
}
export async function collectImages(config,answer,before) {
  const roots=imageRoots(config),trusted=[];
  for(const root of roots){try{const canonical=await realpath(root);if(relative(root,canonical)==='')trusted.push(canonical);}catch(e){if(e.code!=='ENOENT')throw e;}}
  const links=[...answer.matchAll(/!?\[[^\]\n]*\]\(((?:\/|[A-Za-z]:[\\/])[^)\n]+)\)/g)].map(m=>({markdown:m[0],path:m[1]}));
  const after=await imageSnapshot(config);
  const candidates=[...links.map(l=>l.path),...[...after.keys()].filter(p=>!before.has(p))];
  const images=[],seen=new Set();let rejected=false;
  for(const path of candidates){
    if(images.length>=4)break;
    let handle;
    try {
      const canonical=await realpath(path);
      if(!trusted.some(root=>inside(root,canonical))||seen.has(canonical)){if(!seen.has(canonical))rejected=true;continue;}
      seen.add(canonical);handle=await open(canonical,'r');const info=await handle.stat();
      if(!info.isFile()||info.size<12||info.size>50*1024*1024){rejected=true;continue;}
      const bytes=await handle.readFile();
      const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
      const jpg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
      const webp=bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
      if(!png&&!jpg&&!webp){rejected=true;continue;}
      images.push({bytes,name:basename(canonical)});
    } catch(e){if(['ENOENT','EISDIR','EACCES'].includes(e.code))rejected=true;else throw e;}
    finally {await handle?.close();}
  }
  // A server-local link is unusable in MAX and must not be presented as a download.
  let text=answer;
  for(const link of links)text=text.replace(link.markdown,'');
  return {images,text:text.trim(),rejected};
}
