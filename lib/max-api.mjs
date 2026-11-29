import { Readable } from 'node:stream';
import { writeBoundedStream } from './bounded-download.mjs';

export const MAX_API_ROOT = 'https://platform-api2.max.ru';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const secureUrl = value => {
  try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password) return url; } catch {}
  throw new MaxApiError(400, 'invalid_media_url');
};

// MAX IDs are int64. JSON.parse alone silently rounds large IDs before a reviver.
export function parseMaxJson(text) {
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[^"\d-]+|./gs) || [];
  return JSON.parse(tokens.map(token => /^-?\d+$/.test(token) && !Number.isSafeInteger(Number(token))
    ? JSON.stringify(token) : token).join(''));
}

export class MaxApiError extends Error {
  constructor(status, code, { ambiguous = false, retryAfter = 1 } = {}) {
    super(ambiguous ? 'MAX network timeout: delivery may have completed' : `MAX API ${status}: ${code || 'request_failed'}`);
    this.name = 'MaxApiError';
    this.status = status;
    this.code = code;
    this.ambiguous = ambiguous;
    this.error_code = ambiguous ? 0 : status;
    this.parameters = { retry_after: retryAfter };
  }
}

export class MaxApi {
  constructor(token, { root = MAX_API_ROOT, fetch: fetchImpl = globalThis.fetch, now = Date.now, wait = sleep } = {}) {
    if (!token || /[\r\n]/.test(token)) throw new Error('MAX token is required');
    if (new URL(root).protocol !== 'https:') throw new Error('MAX API requires HTTPS');
    this.token = token;
    this.root = root.replace(/\/$/, '');
    this.fetch = fetchImpl;
    this.now = now;
    this.wait = wait;
    this.nextGlobal = 0;
    this.nextRecipient = new Map();
    this.gate = Promise.resolve();
  }

  async throttle(recipient) {
    const run = this.gate.then(async () => {
      const key = recipient == null ? null : String(recipient);
      const at = Math.max(this.now(), this.nextGlobal, key ? this.nextRecipient.get(key) || 0 : 0);
      await this.wait(Math.max(0, at - this.now()));
      this.nextGlobal = at + 40; // below the documented 30 rps
      if (key) this.nextRecipient.set(key, at + 550);
    });
    this.gate = run.catch(() => {});
    return run;
  }

  async request(method, path, { query = {}, body, signal, recipient } = {}) {
    await this.throttle(recipient);
    const url = new URL(this.root + path);
    for (const [key, value] of Object.entries(query)) if (value != null) url.searchParams.set(key, String(value));
    let response;
    try {
      response = await this.fetch(url, {
        method, headers: { Authorization: this.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(100_000)]) : AbortSignal.timeout(100_000), redirect: 'error',
      });
    } catch {
      // Never include the request URL, token, signed media URLs or raw server body in errors.
      throw new MaxApiError(0, 'network', { ambiguous: true });
    }
    let result;
    try { result = parseMaxJson(await response.text()); }
    catch { throw new MaxApiError(response.status, 'invalid_response', {
      ambiguous: method !== 'GET' && (response.ok || (path === '/messages' && response.status >= 500)),
    }); }
    if (!response.ok || result?.success === false) {
      const code = typeof result?.code === 'string' && !result.code.includes(this.token)
        && /^[A-Za-z0-9_.-]{1,80}$/.test(result.code) ? result.code : 'request_failed';
      throw new MaxApiError(response.ok ? 400 : response.status, code, {
        ambiguous: method === 'POST' && path === '/messages' && response.status >= 500,
        retryAfter: Number(response.headers.get('retry-after')) || 1,
      });
    }
    return result;
  }

  async upload(type, input, { maxBytes = 50 * 1024 * 1024, signal } = {}) {
    const info = await this.request('POST', '/uploads', { query: { type }, signal });
    const url = secureUrl(info.url);
    const raw = await input.toRaw();
    const chunks = [];
    let bytes = 0;
    const stream = raw instanceof Uint8Array ? [raw] : raw;
    for await (const chunk of stream) {
      bytes += chunk.length;
      if (bytes > maxBytes) { raw.destroy?.(); throw new MaxApiError(413, 'file_too_large'); }
      chunks.push(chunk);
    }
    const form = new FormData();
    form.append('data', new Blob(chunks), input.filename || 'attachment.bin');
    let response;
    try {
      response = await this.fetch(url, { method: 'POST', body: form,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(300_000)]) : AbortSignal.timeout(300_000), redirect: 'error' });
    } catch { throw new MaxApiError(0, 'upload_network', { ambiguous: true }); }
    if (!response.ok) throw new MaxApiError(response.status, 'upload_failed');
    let data;
    const rawResponse = await response.text();
    // Audio/video storage acknowledges the binary transfer with XML, while
    // its attachment token was returned by POST /uploads before the transfer.
    if (['video', 'audio'].includes(type) && info.token && /^\s*<retval>1<\/retval>\s*$/.test(rawResponse)) data = {};
    else {
      try { data = parseMaxJson(rawResponse); }
      catch { throw new MaxApiError(502, 'invalid_upload_response'); }
    }
    if (data?.success === false) throw new MaxApiError(400, data.code);
    // Image uploads return a photos map; other uploads return an attachment token.
    const payload = type === 'image' && data.photos ? { photos: data.photos }
      : { token: data.token || info.token };
    if (!payload.photos && !payload.token) throw new MaxApiError(502, 'missing_upload_token');
    return { type, payload };
  }

  async sendAttachment(chatId, attachment, body = {}) {
    // Only the explicit "not ready" rejection is safe to retry automatically.
    const readyUntil = this.now() + 90_000;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.request('POST', '/messages', {
          query: { chat_id: chatId }, recipient: chatId,
          body: { ...body, attachments: [attachment, ...(body.attachments || [])] },
        });
      } catch (error) {
        const delay = Math.min(500 * 2 ** attempt, 5000);
        if (error.code !== 'attachment.not.ready' || attempt >= 20 || this.now() + delay > readyUntil) throw error;
        await this.wait(delay);
      }
    }
  }

  async download(reference, target, options) {
    // Refresh the URL from its message, rather than persisting signed URLs as file IDs.
    let ref;
    try { ref = JSON.parse(reference); } catch { throw new MaxApiError(400, 'invalid_media_reference'); }
    if (typeof ref.messageId !== 'string' || !Number.isInteger(ref.index) || ref.index < 0)
      throw new MaxApiError(400, 'invalid_media_reference');
    for (let attempt = 0; attempt < 2; attempt++) {
      const message = await this.request('GET', `/messages/${encodeURIComponent(ref.messageId)}`);
      const attachment = (ref.forwarded ? message.link?.message : message.body)?.attachments?.[ref.index];
      if (!attachment || (ref.type && ref.type !== attachment.type)) throw new MaxApiError(400, 'media_changed');
      let url = attachment.payload?.url;
      if (attachment.type === 'video' && attachment.payload?.token) {
        const video = await this.request('GET', `/videos/${encodeURIComponent(attachment.payload.token)}`);
        url = ['mp4_1080', 'mp4_720', 'mp4_480', 'mp4_360', 'mp4_240', 'mp4_144'].map(key => video.urls?.[key]).find(Boolean) || url;
      }
      if (!url) throw new MaxApiError(400, 'media_url_unavailable');
      url = secureUrl(url);
      let response;
      try { response = await this.fetch(url, { signal: AbortSignal.timeout(300_000), redirect: 'error' }); }
      catch { throw new MaxApiError(0, 'download_network', { ambiguous: true }); }
      if ([401, 403, 404].includes(response.status) && attempt === 0) { await response.body?.cancel(); continue; }
      if (!response.ok || !response.body) throw new MaxApiError(response.status, 'download_failed');
      const stream = Readable.fromWeb(response.body);
      stream.headers = { 'content-length': response.headers.get('content-length') };
      try { return await writeBoundedStream(stream, target, options); }
      catch (error) { stream.destroy(); throw error; }
    }
  }
}
