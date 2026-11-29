import { readFile, readdir, mkdir, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { inside } from './config.mjs';

export class SharedMemory {
  constructor(workspace) { this.workspace = workspace; this.directory = join(workspace, 'memory', 'max'); }
  async init() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!inside(await realpath(this.workspace), await realpath(this.directory))) throw new Error('MAX memory escapes workspace');
  }
  async context() {
    const dna = ['SOUL.md','USER.md','MEMORY.md','MISSION.md','GOALS.md','PROJECTS.md','PREFERENCES.md','LEARNED.md'];
    let result = '';
    for (const name of dna) {
      try { result += `\n[${name}]\n${(await readFile(join(this.workspace, name), 'utf8')).slice(0, 5000)}`; }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    // All MAX conversations share these notes; recent Jarvis diaries are visible too.
    for (const dir of [join(this.workspace, 'memory'), this.directory]) {
      const names = (await readdir(dir)).filter(n => /^[\w.-]+\.md$/.test(n)).sort().slice(-12);
      for (const name of names) result += `\n[Memory: ${name}]\n${(await readFile(join(dir,name),'utf8')).slice(-2000)}`;
    }
    return result.slice(-45000);
  }
  async remember({ chat, actor, text, answer = '' }) {
    // Exclusive unique fragments avoid replacing Telegram's diary/DNA/SQLite files.
    const path = join(this.directory, `${new Date().toISOString().replace(/[:.]/g,'-')}-${randomUUID()}.md`);
    await writeFile(path, `# MAX memory\nChat: ${chat}\nAuthor: ${JSON.stringify(actor)}\n\nUser:\n${text.slice(0,8000)}\n\nAssistant:\n${answer.slice(0,8000)}\n`, { flag:'wx', mode:0o600, flush:true });
    return path;
  }
}
