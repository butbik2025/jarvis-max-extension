import { loadConfig } from '../lib/config.mjs';
import { MaxApi } from '../lib/max-api.mjs';
const c=await loadConfig();
const api=new MaxApi(c.token);
const action=process.argv[2];
if(action==='list') {
  const r=await api.request('GET','/subscriptions');
  console.info(JSON.stringify((r.subscriptions||[]).map(s=>({url:s.url,time:s.time}))));
} else if(action==='register') {
  if(c.mode!=='webhook'||!c.webhookUrl)throw new Error('Configure MAX_WEBHOOK_URL and webhook mode');
  const r=await api.request('GET','/subscriptions');
  if(r.subscriptions?.some(s=>s.url!==c.webhookUrl))throw new Error('Another webhook exists. It was not replaced. Use a separate MAX bot.');
  // Verify the proxy, secret and durable inbox before registering real traffic.
  const probe=await fetch(c.webhookUrl,{method:'POST',headers:{'Content-Type':'application/json','X-Max-Bot-Api-Secret':c.secret},body:JSON.stringify({update_type:'connection_probe'}),signal:AbortSignal.timeout(15000),redirect:'error'});
  if(!probe.ok)throw new Error('Webhook probe failed; subscription unchanged');
  await api.request('POST','/subscriptions',{body:{url:c.webhookUrl,secret:c.secret,update_types:['bot_started','bot_stopped','dialog_removed','message_created','message_callback']}});
  console.info('Webhook registered.');
} else if(action==='remove') {
  if(!c.webhookUrl)throw new Error('MAX_WEBHOOK_URL is required');
  await api.request('DELETE','/subscriptions',{query:{url:c.webhookUrl}});
  console.info('Only this extension webhook was removed.');
} else throw new Error('Usage: node --env-file=.env scripts/webhook.mjs list|register|remove');
