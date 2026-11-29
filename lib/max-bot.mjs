import { Bot } from 'grammy';
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { MaxApi, MaxApiError, parseMaxJson } from './max-api.mjs';
import { MaxInbox } from './max-inbox.mjs';
import { normalizeMaxUpdate, maxKeyboard, maxMessageResult, maxUnavailableInput } from './max-update.mjs';
import { MaxGroupAccess, maxStartCommand } from './max-group-access.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const MEDIA = { sendPhoto: ['image', 'photo'], sendDocument: ['file', 'document'],
  sendVideo: ['video', 'video'], sendAudio: ['audio', 'audio'], sendVoice: ['audio', 'voice'],
  sendAnimation: ['video', 'animation'] };

function messageBody(payload) {
  return {
    ...(payload.text != null ? { text: payload.text } : {}),
    ...(payload.parse_mode ? { format: payload.parse_mode.toLowerCase() === 'html' ? 'html' : 'markdown' } : {}),
    ...(payload.reply_markup ? { attachments: maxKeyboard(payload.reply_markup) } : {}),
    ...(payload.reply_parameters?.message_id != null ? { link: { type: 'reply', mid: String(payload.reply_parameters.message_id) } } : {}),
  };
}

/** A migration bridge, not a Telegram API proxy. grammY is used only as the
 * existing command/middleware dispatcher. Every outbound operation terminates
 * here; there is deliberately no fallback to Telegram's HTTP transport. */
export class MaxBot extends Bot {
  constructor(token, { max = {} } = {}) {
    super(token);
    this.max = max;
    this.maxApi = max.api || new MaxApi(token);
    this.groups = new MaxGroupAccess(max.stateDir, max.groupChatIds || []);
    this.inbox = new MaxInbox(join(max.stateDir, 'max-inbox'));
    this.abort = null;
    this.worker = null;
    this.busy = false;
    this.sequence = 0;
    this.deliveryPaused = false;
    this.lastLifecycleAt = 0;
    this.activeKey = null;
    this.recoveryConfirmations = new Map();
    this.health = { lastIncomingAt: null, lastPollAt: null, lastDeliveryAt: null, lastError: null };
    this.ownerChatId = max.ownerChatId ? String(max.ownerChatId) : null;
    this.use(async (ctx, next) => {
      if (ctx.chat?.type === 'private') return next();
      if (!this.groups.registered(ctx.chat?.id, ctx.from?.id)) return;
      ctx.maxGroupAuthorized = true;
      const text = ctx.message?.text || '';
      const allowedCallback = /^(confirm_continue|confirm_stop)$/.test(ctx.callbackQuery?.data || '');
      if ((ctx.callbackQuery && !allowedCallback) || (text.startsWith('/') && !/^\/(?:voice|remember|help|status)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text))) {
        if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Настройки доступны владельцу в личном чате.' });
        else await ctx.reply('В группе доступны сообщения, вложения, /voice, /remember, /help и /status. Для регистрации — /start. Настройки ботa доступны владельцу в личном чате.');
        return;
      }
      await next();
    });
    this.api.config.use(async (_previous, method, payload, signal) => {
      try { return { ok: true, result: await this.translate(method, payload, signal) }; }
      catch (error) {
        // A network error must reach the artifact pipeline as ambiguous. An API
        // error is a known rejection and can use the existing retry UX.
        if (error.ambiguous || !(error instanceof MaxApiError)) throw error;
        return { ok: false, error_code: error.error_code,
          description: error.message, parameters: error.parameters };
      }
    });
  }

  async init(signal) {
    const info = await this.maxApi.request('GET', '/me', { signal });
    if (String(info.user_id) !== String(this.max.botId)) throw new Error('MAX bot ID differs from configured identity');
    this.botInfo = { id: String(info.user_id), is_bot: true, first_name: info.first_name || info.name || 'Jarvis MAX',
      username: info.username || 'nadia', can_join_groups: this.groups.chatIds.size > 0, can_read_all_group_messages: false,
      supports_inline_queries: false };
    await this.inbox.init();
    await this.groups.init();
    try {
      const status = JSON.parse(await readFile(join(this.max.stateDir, 'max-status.json'), 'utf8'));
      this.deliveryPaused = !!status.paused;
      this.lastLifecycleAt = Number(status.lifecycleAt) || 0;
    }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  async translate(method, payload, signal) {
    const api = this.maxApi;
    // A scheduled task/turn must never redirect output to an arbitrary chat.
    // Before the owner starts this bot there is deliberately no fallback route.
    let recipient = payload.chat_id;
    if (recipient != null) {
      if (this.deliveryPaused) throw new MaxApiError(403, 'delivery_paused');
      if (this.groups.enabled(recipient)) recipient = String(recipient);
      else if (!this.ownerChatId || ![String(this.ownerChatId), String(this.max.adminId)].includes(String(recipient)))
        throw new MaxApiError(403, 'unverified_recipient');
      else recipient = this.ownerChatId;
    }
    if (method === 'getMe') return this.botInfo;
    if (method === 'setMyCommands') return api.request('PATCH', '/me/commands', {
      body: { commands: (payload.commands || []).slice(0, 32).map(({ command, description }) => ({ name: command, description })) }, signal });
    if (method === 'sendChatAction') {
      const action = { typing: 'typing_on', upload_photo: 'sending_photo', upload_video: 'sending_video',
        upload_voice: 'sending_audio', record_voice: 'sending_audio', upload_audio: 'sending_audio',
        upload_document: 'sending_file', record_video: 'sending_video', record_video_note: 'sending_video',
        upload_video_note: 'sending_video' }[payload.action];
      if (!action) return true;
      await api.request('POST', `/chats/${encodeURIComponent(recipient)}/actions`, { body: { action }, recipient, signal });
      return true;
    }
    if (method === 'getFile') throw new MaxApiError(400, 'use_max_download');
    if (method === 'sendMessage') {
      if (payload.text?.length > 4000) throw new MaxApiError(400, 'text_too_long');
      const response = await api.request('POST', '/messages', { query: { chat_id: recipient,
        disable_link_preview: payload.link_preview_options?.is_disabled },
        body: messageBody(payload), recipient, signal });
      this.health.lastDeliveryAt = Date.now();
      return maxMessageResult(response, recipient);
    }
    if (method === 'editMessageText' || method === 'editMessageReplyMarkup') {
      if (payload.text?.length > 4000) throw new MaxApiError(400, 'text_too_long');
      const body = messageBody(payload);
      if (method === 'editMessageReplyMarkup') {
        const current = await api.request('GET', `/messages/${encodeURIComponent(payload.message_id)}`, { signal });
        body.attachments = [
          ...(current.body?.attachments || []).filter(item => item.type !== 'inline_keyboard')
            .map(item => ({ type: item.type, payload: item.payload?.token ? { token: item.payload.token } : item.payload })),
          ...maxKeyboard(payload.reply_markup),
        ];
      }
      await api.request('PUT', '/messages', { query: { message_id: payload.message_id }, body, recipient, signal });
      return { message_id: payload.message_id, chat: { id: recipient, type: 'private' }, text: payload.text };
    }
    if (method === 'deleteMessage') {
      await api.request('DELETE', '/messages', { query: { message_id: payload.message_id }, recipient, signal });
      return true;
    }
    if (method === 'answerCallbackQuery') {
      await api.request('POST', '/answers', { query: { callback_id: payload.callback_query_id },
        body: { notification: payload.text || 'Принято' }, signal });
      return true;
    }
    if (MEDIA[method]) {
      const [type, field] = MEDIA[method];
      const input = payload[field];
      if (!input?.toRaw) throw new MaxApiError(400, 'local_input_file_required');
      const attachment = await api.upload(type, input, { signal });
      const response = await api.sendAttachment(recipient, attachment,
        messageBody({ ...payload, text: payload.caption }));
      this.health.lastDeliveryAt = Date.now();
      return maxMessageResult(response, recipient);
    }
    throw new MaxApiError(400, `unsupported_method_${method}`);
  }

  accepts(update) {
    // First pilot is a private single-owner agent, matching Jarvis MAX's owner gate.
    const actor = update.callback?.user || update.message?.sender || update.user;
    const chatType = update.message?.recipient?.chat_type;
    if (chatType === 'chat') {
      const chatId = update.message.recipient.chat_id;
      return ['message_created', 'message_callback'].includes(update.update_type) && !actor?.is_bot && this.groups.enabled(chatId)
        && ((update.update_type === 'message_created' && maxStartCommand(update.message.body?.text)) || this.groups.registered(chatId, actor?.user_id));
    }
    return String(actor?.user_id) === String(this.max.adminId) &&
      (!chatType || chatType === 'dialog') &&
      ['bot_started', 'bot_stopped', 'dialog_removed', 'message_created', 'message_callback'].includes(update.update_type);
  }

  async accept(update) {
    if (!update || typeof update !== 'object') return { ignored: true };
    if (!this.accepts(update)) return { ignored: true };
    const chatId = update.chat_id || update.message?.recipient?.chat_id;
    if (!chatId) return { ignored: true };
    const group = update.message?.recipient?.chat_type === 'chat' && this.groups.enabled(chatId);
    if (!group && this.ownerChatId && this.ownerChatId !== String(chatId)) return { ignored: true };
    if (!group) this.ownerChatId = String(chatId);
    this.health.lastIncomingAt = Date.now();
    const result = await this.inbox.enqueue(update);
    this.drain().catch(() => {});
    return result;
  }

  async drain() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const { key, update, receivedAt, nextInput = 0, audioAsVoice: storedVoice } of await this.inbox.pending()) {
        if (this.abort?.signal.aborted) break;
        const chatId = update.chat_id || update.message?.recipient?.chat_id;
        const group = update.message?.recipient?.chat_type === 'chat' && this.groups.enabled(chatId);
        if (!this.accepts(update) || !chatId || (!group && this.ownerChatId && this.ownerChatId !== String(chatId))) {
          await this.inbox.finish(key); continue;
        }
        if (!group) this.ownerChatId = String(chatId);
        // If a process dies mid-handler, do not rerun a possibly started AI job.
        // Leave an uncertain record for explicit recovery/inspection.
        this.activeKey = key;
        let checkpoint = nextInput;
        // All new MAX audio goes through speech recognition. Keep a persisted
        // decision for recovery of requests started by an earlier release.
        const audioAsVoice = storedVoice ?? true;
        await this.inbox.put(key, { state: 'processing', receivedAt, update, nextInput: checkpoint, audioAsVoice });
        try {
          if (group && maxStartCommand(update.message.body?.text)) {
            const member = await this.groups.register(chatId, update.message.sender);
            await this.api.sendMessage(chatId, `Участник ${member.name || member.id} зарегистрирован в Jarvis MAX. В этой группе доступна общая память и проекты. Пиши сообщение или присылай голосовое, фото и файлы. Каждый участник получает доступ после своего /start. Личный диалог и настройки владельца остаются отдельно.`);
            await this.inbox.finish(key); continue;
          }
          if (['bot_stopped', 'dialog_removed', 'bot_started'].includes(update.update_type)) {
            if (Number(update.timestamp) < this.lastLifecycleAt) { await this.inbox.finish(key); continue; }
            this.deliveryPaused = update.update_type !== 'bot_started';
            this.lastLifecycleAt = Number(update.timestamp) || Date.now();
            const statusPath = join(this.max.stateDir, 'max-status.json');
            await writeFile(statusPath + '.tmp', JSON.stringify({ paused: this.deliveryPaused, lifecycleAt: this.lastLifecycleAt }), { mode: 0o600, flush: true });
            await rename(statusPath + '.tmp', statusPath);
            if (this.deliveryPaused) { await this.inbox.finish(key); continue; }
          }
          if (this.deliveryPaused) {
            await this.inbox.put(key, { state: 'failed', reason: 'delivery_paused', receivedAt, update, nextInput: checkpoint, audioAsVoice });
            continue;
          }
          const inputs = normalizeMaxUpdate(update, { updateId: ++this.sequence, audioAsVoice });
          if (!inputs.length) {
            const unavailable = maxUnavailableInput(update);
            console.info('[max-input-unavailable]', JSON.stringify(unavailable.diagnostic));
            await this.api.sendMessage(chatId, unavailable.text);
          }
          for (let index = checkpoint; index < inputs.length; index++) {
            await this.handleUpdate(inputs[index]);
            checkpoint = index + 1;
            await this.inbox.put(key, { state: 'processing', receivedAt, update, nextInput: checkpoint, audioAsVoice });
          }
          await this.inbox.finish(key);
        } catch (error) {
          this.health.lastError = 'handler_failed';
          await this.inbox.put(key, { state: 'failed', receivedAt, failedAt: Date.now(), update, nextInput: checkpoint, audioAsVoice });
          await this.errorHandler(error);
        } finally { this.activeKey = null; }
      }
    } finally { this.busy = false; }
  }

  async start(options = {}) {
    if (this.abort) throw new Error('MAX receiver is already running');
    this.abort = new AbortController();
    try {
      await this.inbox.init();
      const subscriptions = await this.maxApi.request('GET', '/subscriptions');
      if (this.max.mode === 'polling' && subscriptions.subscriptions?.length)
        throw new Error('MAX webhook is active; polling is refused');
      if (this.max.mode === 'webhook') await this.startWebhook();
      else if (this.max.mode !== 'polling') throw new Error('Choose MAX_UPDATES_MODE=webhook or polling');
      await options.onStart?.(this.botInfo);
      await this.inbox.prune();
      this.worker = setInterval(() => this.drain().catch(() => {}), 500);
      await this.drain();
      if (this.max.mode === 'polling') await this.poll();
      else if (!this.abort.signal.aborted) await new Promise(resolve => this.abort.signal.addEventListener('abort', resolve, { once: true }));
    } finally { await this.stop(); this.abort = null; }
  }

  async poll() {
    const abort = this.abort;
    const path = join(this.max.stateDir, 'max-poll-marker.json');
    let marker;
    try { marker = JSON.parse(await readFile(path, 'utf8')).marker; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    while (!abort.signal.aborted) {
      let response;
      try {
        response = await this.maxApi.request('GET', '/updates', {
          query: { timeout: 30, marker, types: 'bot_started,bot_stopped,dialog_removed,message_created,message_callback' }, signal: abort.signal,
        });
      } catch (error) { if (abort.signal.aborted) break; throw error; }
      if (!Array.isArray(response.updates) || (response.updates.length && response.marker == null))
        throw new MaxApiError(502, 'invalid_updates_batch');
      if (response.marker != null && !(typeof response.marker === 'string' && /^\d+$/.test(response.marker))
        && !Number.isSafeInteger(response.marker)) throw new MaxApiError(502, 'invalid_updates_marker');
      // Persist inbox BEFORE advancing marker. A crash re-fetches safe duplicates.
      for (const update of response.updates || []) await this.accept(update);
      marker = response.marker ?? marker;
      this.max.onPoll?.();
      this.health.lastPollAt = Date.now();
      await writeFile(path + '.tmp', JSON.stringify({ marker }), { mode: 0o600, flush: true });
      await rename(path + '.tmp', path);
      await sleep(350);
    }
  }

  async startWebhook() {
    const { secret, port, path = '/max/webhook' } = this.max;
    if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret || '')) throw new Error('MAX_WEBHOOK_SECRET must be 32–256 URL-safe characters');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('MAX_LISTEN_PORT is required');
    this.server = createServer((req, res) => this.handleWebhookRequest(req, res));
    this.server.requestTimeout = 15_000;
    this.server.headersTimeout = 10_000;
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, this.max.host || '127.0.0.1', resolve);
    });
    // Never replace a production subscription as a side effect of starting dev.
  }

  async handleWebhookRequest(req, res) {
      const { secret, path = '/max/webhook' } = this.max;
      if (req.method !== 'POST' || req.url !== path) { res.writeHead(404).end(); return; }
      const actual = Buffer.from(String(req.headers['x-max-bot-api-secret'] || ''));
      const expected = Buffer.from(secret);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) { res.writeHead(403).end(); return; }
      const chunks = [];
      let size = 0;
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 1024 * 1024) { res.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        let update;
        try { update = parseMaxJson(Buffer.concat(chunks).toString('utf8')); }
        catch { res.writeHead(400).end(); return; }
        if (!update || typeof update !== 'object' || typeof update.update_type !== 'string') { res.writeHead(400).end(); return; }
        await this.accept(update);
        res.writeHead(200).end('OK');
      } catch { if (!res.headersSent) res.writeHead(503).end(); }
  }

  async stop() {
    this.abort?.abort();
    clearInterval(this.worker);
    const server = this.server;
    this.server = null;
    if (server) await new Promise(resolve => server.close(resolve));
  }

  async parked() {
    return (await this.inbox.records(['processing', 'failed'])).filter(record => record.key !== this.activeKey);
  }

  async recover(key, action, { acknowledgeDuplicateRisk = false } = {}) {
    if (key === this.activeKey) throw new Error('This request is still running');
    await this.inbox.recover(key, { action, acknowledgeDuplicateRisk });
  }
}
