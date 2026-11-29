import { open } from 'node:fs/promises';
import { extname } from 'node:path';

const TEXT = new Set(['.txt','.md','.csv','.json','.jsonl','.log','.xml','.yaml','.yml','.html','.css','.js','.mjs','.py','.sql']);
/** Provide bounded evidence without requiring a model-generated shell command. */
export async function textPreview(path, { edgeBytes = 16 * 1024 } = {}) {
  if (!TEXT.has(extname(path).toLowerCase())) return null;
  const file=await open(path,'r');
  try {
    const {size}=await file.stat();
    const first=Buffer.alloc(Math.min(size,edgeBytes));
    await file.read(first,0,first.length,0);
    if(first.includes(0))return null;
    if(size<=edgeBytes)return {bytes:size,complete:true,text:first.toString('utf8')};
    if(size<=2*edgeBytes){const rest=Buffer.alloc(size-first.length);await file.read(rest,0,rest.length,first.length);return{bytes:size,complete:true,text:Buffer.concat([first,rest]).toString('utf8')};}
    const last=Buffer.alloc(edgeBytes);await file.read(last,0,last.length,size-last.length);
    if(last.includes(0))return null;
    return {bytes:size,complete:false,omittedBytes:size-first.length-last.length,head:first.toString('utf8'),tail:last.toString('utf8')};
  } finally {await file.close();}
}
