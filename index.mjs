import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.mjs';
import { createRuntime } from './lib/runtime.mjs';

export async function main() {
  const version=JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8')).version;
  const config = await loadConfig();
  await mkdir(config.state,{recursive:true,mode:0o700});
  const lock = join(config.state,'process.lock');
  try { await mkdir(lock,{mode:0o700}); }
  catch(e) { if(e.code==='EEXIST') throw new Error('MAX_STATE_LOCKED: stop the old process; doctor explains stale lock recovery'); throw e; }
  await writeFile(join(lock,'pid'),String(process.pid),{mode:0o600});
  let runtime;
  const stop = () => runtime?.stop().catch(()=>{});
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  try {
    runtime = await createRuntime(config);
    await runtime.bot.start({onStart:()=>console.info(`Jarvis MAX ${version} ready`)});
  } finally {
    process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);
    await runtime?.stop();
    await rm(lock,{recursive:true});
  }
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main().catch(()=>{console.error('Jarvis MAX startup failed. Check configuration, local CLI login and state lock with npm run doctor.');process.exitCode=1;});
}
