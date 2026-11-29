---
name: jarvis-max-extension
description: Install or maintain the independent MAX channel alongside an existing Ntmib/jarvis-architect agent, with shared workspace memory and private or group chats.
---

Read INSTALL.md in this repository. This is an independent Node.js service, not
a native Jarvis channel plugin. Clone a reviewed release into a separate path;
never run upstream setup-bot.sh/update-bot.sh or replace the Telegram installation.

Discover the existing Jarvis user, home, workspace and active Telegram service
without displaying env secrets or personal memory. The configured workspace must
already contain MEMORY.md. The MAX service uses the same Jarvis user/CLI login,
separate MAX_STATE_DIR, and writes unique memory/max/*.md fragments. It does not
share Telegram's sessions.json, owner.json, state.json or memory.db.

Install with bash install.sh as that user. The operator enters secrets locally via
npm run configure; never request the token in chat or put it in argv. If another
MAX webhook exists, keep it and use another bot. Select/register a free listener
port according to the host's registry; configure HTTPS forwarding, trust a
verified CA if required, and follow the explicit service/webhook steps in INSTALL.md.

Groups are disabled by default. Explain that all admitted members share the same
assistant memory (including the owner's context); enable only operator-selected
groups. Each participant must send their own /start. This is one trusted team,
not a multitenant service or a permissions sandbox for individual group members.

Record Telegram PID/code hash before and after install. Test text, memory across
DM/group, member registration and enabled ASR/media. Report checks actually run;
local mocked tests are not live MAX acceptance. An uncertain inbox item must not
be automatically retried: inspect it with scripts/inbox.mjs and require explicit
duplicate-risk acknowledgement for retry. Do not change Telegram to resolve it.
