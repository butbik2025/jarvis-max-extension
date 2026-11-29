import { readFile, readdir, mkdir, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { inside } from './config.mjs';

export class SharedMemory {
  constructor(workspace) { this.workspace = workspace; this.directory = join(workspace, 'memory', 'max'); }
  async init() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!inside(await realpath(this.workspace), await realpath(this.directory))) throw new Error('MAX memory escapes workspace');
    // Recognize explicit /remember notes written by releases before 0.1.2.
    // Add independent markers; never rewrite/rename the user's original notes.
    for(const name of await readdir(this.directory)) {
      if(!/^\d[\w.-]+\.md$/.test(name)||/-(?:note|turn)-/.test(name))continue;
      const text=await readFile(join(this.directory,name),'utf8');
      if(text.startsWith('# MAX memory\n')&&/\nAssistant:\n\s*$/.test(text))
        await writeFile(join(this.directory,name+'.note'),'explicit remember note\n',{flag:'wx',mode:0o600}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    }
  }
  async context({query=''}={}) {
    const dna = ['SOUL.md','USER.md','MEMORY.md','MISSION.md','GOALS.md','PROJECTS.md','PREFERENCES.md','LEARNED.md'];
    let result = '';
    for (const name of dna) {
      try { result += `\n[${name}]\n${(await readFile(join(this.workspace, name), 'utf8')).slice(0, Math.max(0,Math.min(5000,20000-result.length)))}`; }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    const entries=await readdir(this.directory);
    const notes=entries.filter(n=>/^[\w.-]+\.md$/.test(n)).sort();
    const pinned=notes.filter(n=>n.includes('-note-')||entries.includes(n+'.note'));
    const add=async(dir,names,budget,{tail=false}={})=>{
      let used=0;
      for(const name of names){if(used>=budget)break;const raw=await readFile(join(dir,name),'utf8');const text=tail?raw.slice(-2000):raw.slice(0,4000);const block=`\n[Memory: ${name}]\n${text}`;const part=block.slice(0,budget-used);result+=part;used+=part.length;}
    };
    // Explicit notes have their own budget; a media burst cannot evict them.
    await add(this.directory,pinned.slice(-40).reverse(),10000);
    const diaries=(await readdir(join(this.workspace,'memory'))).filter(n=>/^[\w.-]+\.md$/.test(n)).sort().slice(-6);
    await add(join(this.workspace,'memory'),diaries.reverse(),3000,{tail:true});
    const turns=notes.filter(n=>!pinned.includes(n));
    const recent=turns.slice(-3).reverse();
    await add(this.directory,recent,6000,{tail:true});
    const terms=[...new Set((query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)||[]).map(s=>s.slice(0,5)))];
    if(terms.length){
      const scored=[];
      for(const name of turns.slice(-80).filter(n=>!recent.includes(n))){
        const raw=(await readFile(join(this.directory,name),'utf8')).toLowerCase();
        const score=terms.filter(t=>raw.includes(t)).length;
        if(score)scored.push({name,score});
      }
      scored.sort((a,b)=>b.score-a.score||b.name.localeCompare(a.name));
      await add(this.directory,scored.slice(0,3).map(r=>r.name),6000,{tail:true});
    }
    return result.slice(0,45000);
  }
  async remember({ chat, actor, text, answer = '' }) {
    // Exclusive unique fragments avoid replacing Telegram's diary/DNA/SQLite files.
    const path = join(this.directory, `${new Date().toISOString().replace(/[:.]/g,'-')}-${answer?'turn':'note'}-${randomUUID()}.md`);
    await writeFile(path, `# MAX memory\nChat: ${chat}\nAuthor: ${JSON.stringify(actor)}\n\nUser:\n${text.slice(0,8000)}\n\nAssistant:\n${answer.slice(0,8000)}\n`, { flag:'wx', mode:0o600, flush:true });
    return path;
  }
}
