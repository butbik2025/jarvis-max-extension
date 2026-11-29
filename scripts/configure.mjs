import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

// Do not put tokens in argv, chat prompts or shell history. Read from the terminal.
async function hidden(question) {
  if (!stdin.isTTY) throw new Error('Use an interactive terminal for secret input');
  stdout.write(question);
  stdin.setRawMode(true);stdin.resume();
  return new Promise((done,reject) => {
    let value='';
    const listener = chunk => {
      for (const c of chunk.toString()) {
        if (c==='\u0003') {cleanup();reject(new Error('Cancelled'));return;}
        if (c==='\r' || c==='\n') {cleanup();done(value);return;}
        if (c==='\u007f' || c==='\b') value=value.slice(0,-1);
        else if (c>=' ') value+=c;
      }
    };
    const cleanup=()=>{stdin.off('data',listener);stdin.setRawMode(false);stdin.pause();stdout.write('\n');};
    stdin.on('data',listener);
  });
}
const token=await hidden('MAX token (hidden): ');
const rl=createInterface({input:stdin,output:stdout});
try {
  const ask=(q,d='')=>rl.question(q+(d?` [${d}]`:'')+': ').then(v=>v.trim()||d);
  const home=await ask('Existing Jarvis home','/home/agent');
  const admin=await ask('MAX owner user ID');
  const groups=await ask('Allowed MAX group IDs, comma separated (empty = disabled)');
  const provider=await ask('AI provider','claude');
  const mode=await ask('Mode: webhook (production), polling (development)','webhook');
  const port=mode==='webhook'?await ask('Free registered local TCP port for reverse proxy'):'';
  const url=mode==='webhook'?await ask('Public HTTPS webhook URL (proxy must forward it to /max/webhook)'):'';
  const entries={MAX_BOT_TOKEN:token,MAX_ADMIN_ID:admin,MAX_GROUP_CHAT_IDS:groups,JARVIS_HOME:home,
    MAX_STATE_DIR:await ask('Separate MAX state directory',`${home}/.jarvis-max`),MAX_AI_PROVIDER:provider,
    MAX_UPDATES_MODE:mode,MAX_LISTEN_HOST:'127.0.0.1',MAX_LISTEN_PORT:port,MAX_WEBHOOK_URL:url,
    MAX_WEBHOOK_SECRET:randomBytes(32).toString('base64url'),
    MAX_ASR_URL:await ask('Optional OpenAI-compatible ASR URL'),MAX_CLAUDE_TOOLS:'Read,Glob,Grep'};
  for(const [k,v] of Object.entries(entries)) if(/[\r\n"'`\\]/.test(v)) throw new Error(`Unsupported characters in ${k}`);
  const path=resolve(import.meta.dirname,'../.env');
  await writeFile(path,Object.entries(entries).map(([k,v])=>`${k}="${v}"`).join('\n')+'\n',{flag:'wx',mode:0o600});
  console.info('Saved .env mode 0600. Run npm run doctor. Existing .env is never overwritten.');
} finally {rl.close();}
