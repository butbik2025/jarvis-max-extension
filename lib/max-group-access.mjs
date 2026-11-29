import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';

export const maxStartCommand = text => /^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text || '');
export function maxConversationUserId(ctx) {
  return ctx.maxGroupAuthorized ? `maxgroup_${ctx.chat.id}` : String(ctx.from?.id);
}

/** Registration grants access only inside an operator-enabled group, never DM. */
export class MaxGroupAccess {
  constructor(stateDir, chatIds = []) {
    if (!Array.isArray(chatIds) || chatIds.some(id => !/^-?[1-9]\d*$/.test(String(id)))) throw new Error('Invalid MAX group chat IDs');
    this.chatIds = new Set(chatIds.map(String));
    this.path = join(stateDir, 'max-group-members.json');
    this.members = {};
  }
  async init() {
    try { this.members = JSON.parse(await readFile(this.path, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  enabled(chatId) { return this.chatIds.has(String(chatId)); }
  registered(chatId, userId) { return this.enabled(chatId) && !!this.members[String(chatId)]?.[String(userId)]; }
  async register(chatId, actor) {
    if (!this.enabled(chatId) || actor?.is_bot || !/^[1-9]\d*$/.test(String(actor?.user_id))) throw new Error('Unverified MAX group registration');
    const chat = String(chatId), id = String(actor.user_id);
    const members = this.members[chat] ||= {};
    members[id] = { id, name: [actor.first_name || actor.name, actor.last_name].filter(Boolean).join(' ').slice(0, 160),
      registeredAt: members[id]?.registeredAt || new Date().toISOString() };
    await writeFile(this.path + '.tmp', JSON.stringify(this.members), { mode: 0o600, flush: true });
    await rename(this.path + '.tmp', this.path);
    return members[id];
  }
}
