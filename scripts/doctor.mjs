import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../lib/config.mjs';
import { cliEnvironment } from '../lib/agent.mjs';
import { MaxApi } from '../lib/max-api.mjs';
try {
  const c=await loadConfig();
  console.info('Config valid; provider='+c.provider+'; mode='+c.mode);
  const cli=spawnSync(c.provider,['--version'],{env:cliEnvironment(c.home),encoding:'utf8',timeout:15000,windowsHide:true});
  if(cli.status!==0) throw new Error('Provider CLI is unavailable. Install/login locally as the Jarvis user.');
  console.info('Provider CLI available. Authenticated round-trip is checked by sending a MAX message.');
  if(c.provider==='codex') {
    const auth=spawnSync('codex',['login','status'],{env:cliEnvironment(c.home),encoding:'utf8',timeout:15000,windowsHide:true});
    if(auth.status!==0)throw new Error('Codex login is required locally.');
  }
  const info=await new MaxApi(c.token).request('GET','/me');
  console.info('MAX identity reachable; bot ID='+String(info.user_id));
  try {const pid=await readFile(join(c.state,'process.lock/pid'),'utf8');console.info('State lock exists, PID='+pid.trim()+'. Do not remove while that process is alive. After a crash stop the MAX service, verify the PID command and remove only MAX_STATE_DIR/process.lock.');}
  catch(e){if(e.code!=='ENOENT')throw e;}
} catch(e) {console.error(/^[\w ,;=./:()'-]{1,220}$/.test(e.message)?e.message:'Doctor failed. Check TLS trust, credentials and paths locally.');process.exitCode=1;}
