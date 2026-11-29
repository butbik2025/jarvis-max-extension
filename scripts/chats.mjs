// Local, read-only discovery before full configuration. Never prints tokens.
import { MaxApi } from '../lib/max-api.mjs';
try {
  const token=process.env.MAX_BOT_TOKEN;
  if(!token)throw new Error('MAX_BOT_TOKEN is required in a local env file');
  const api=new MaxApi(token),chat=process.argv[2];
  if(chat && !/^-?[1-9]\d*$/.test(chat))throw new Error('Expected a numeric chat ID');
  let marker;
  do {
    const data=await api.request('GET',chat?`/chats/${encodeURIComponent(chat)}/members`:'/chats',{query:{count:100,marker}});
    for(const item of (chat?data.members:data.chats)||[])console.log(JSON.stringify(chat
      ?{user_id:String(item.user_id),name:item.name||item.first_name,is_bot:!!item.is_bot}
      :{chat_id:String(item.chat_id),type:item.type,title:item.title}));
    if(data.marker===marker)break;
    marker=data.marker;
  } while(marker!=null);
} catch {console.error('Discovery failed. Check local token, TLS, chat ID and bot membership/admin rights.');process.exitCode=1;}
