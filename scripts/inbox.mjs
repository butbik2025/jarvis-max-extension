import { loadConfig } from '../lib/config.mjs';
import { MaxInbox } from '../lib/max-inbox.mjs';
import { join } from 'node:path';
const c=await loadConfig(), inbox=new MaxInbox(join(c.state,'max-inbox'));
await inbox.init();
const [action,key,ack]=process.argv.slice(2);
if(action==='list')console.info(JSON.stringify((await inbox.records(['processing','failed','expired'])).map(r=>({key:r.key,state:r.state,receivedAt:r.receivedAt}))));
else {
  // Operator must stop ONLY this MAX service before manipulating the queue.
  const {access}=await import('node:fs/promises');
  let locked=false;try{await access(join(c.state,'process.lock'));locked=true;}catch(e){if(e.code!=='ENOENT')throw e;}
  if(locked)throw new Error('Stop the MAX extension and resolve its process lock first');
  await inbox.recover(key,{action,acknowledgeDuplicateRisk:ack==='--ack-duplicate-risk'});
  console.info('Inbox record updated.');
}
