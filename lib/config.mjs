import { realpath, stat } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute } from 'node:path';

export const inside = (parent, child) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
export async function loadConfig(env = process.env) {
  const id = /^[1-9]\d*$/;
  if (!env.MAX_BOT_TOKEN || /[\r\n]/.test(env.MAX_BOT_TOKEN)) throw new Error('MAX_BOT_TOKEN is required');
  if (!id.test(env.MAX_ADMIN_ID || '')) throw new Error('MAX_ADMIN_ID is required');
  if (!env.JARVIS_HOME || !isAbsolute(env.JARVIS_HOME) || !env.MAX_STATE_DIR || !isAbsolute(env.MAX_STATE_DIR))
    throw new Error('JARVIS_HOME and MAX_STATE_DIR must be absolute paths');
  const home = await realpath(env.JARVIS_HOME), workspace = await realpath(join(home, 'workspace'));
  const state = resolve(env.MAX_STATE_DIR);
  // State cannot alias Jarvis .agent, CLI credentials, workspace or installation.
  let resolvedState;
  try { resolvedState = await realpath(state); } catch (e) { if (e.code !== 'ENOENT') throw e; resolvedState = join(await realpath(resolve(state, '..')), state.split(/[\\/]/).at(-1)); }
  const forbidden = [workspace, join(home, '.agent'), join(home, '.claude'), join(home, '.codex'), resolve(import.meta.dirname, '..')];
  if (resolvedState === home || forbidden.some(p => inside(p, resolvedState) || inside(resolvedState, p))) throw new Error('MAX_STATE_DIR overlaps Jarvis or extension files');
  if (!(await stat(join(workspace, 'MEMORY.md'))).isFile()) throw new Error('Existing Jarvis workspace with MEMORY.md is required');
  const groups = (env.MAX_GROUP_CHAT_IDS || '').split(',').map(x => x.trim()).filter(Boolean);
  if (groups.some(x => !/^-?[1-9]\d*$/.test(x))) throw new Error('Invalid MAX_GROUP_CHAT_IDS');
  const provider = env.MAX_AI_PROVIDER || 'claude';
  if (!['claude', 'codex'].includes(provider)) throw new Error('MAX_AI_PROVIDER must be claude or codex');
  const mode = env.MAX_UPDATES_MODE;
  if (!['webhook', 'polling'].includes(mode)) throw new Error('Choose webhook or development polling');
  const port = Number(env.MAX_LISTEN_PORT);
  if (mode === 'polling' && env.NODE_ENV === 'production') throw new Error('Production requires webhook');
  if (mode === 'webhook' && (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9_-]{32,256}$/.test(env.MAX_WEBHOOK_SECRET || '')))
    throw new Error('Webhook port and 32–256 character secret are required');
  if (env.MAX_WEBHOOK_URL) {
    const u = new URL(env.MAX_WEBHOOK_URL);
    // Public proxies may rewrite a dedicated external path to /max/webhook.
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname === '/')
      throw new Error('MAX_WEBHOOK_URL must be HTTPS with a dedicated path and no credentials/query');
  }
  const asr = env.MAX_ASR_URL;
  if (asr) {
    const u = new URL(asr);
    if (u.username || u.password || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))))
      throw new Error('ASR requires HTTPS or loopback HTTP');
  }
  return { token: env.MAX_BOT_TOKEN, adminId: env.MAX_ADMIN_ID, home, workspace, state: resolvedState,
    groups, provider, model: env.MAX_AI_MODEL || '', mode, port, host: env.MAX_LISTEN_HOST || '127.0.0.1',
    secret: env.MAX_WEBHOOK_SECRET, webhookUrl: env.MAX_WEBHOOK_URL,
    asr, asrToken: env.MAX_ASR_TOKEN, tools: env.MAX_CLAUDE_TOOLS || 'Read,Glob,Grep' };
}
