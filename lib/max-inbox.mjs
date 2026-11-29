import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, readdir, unlink, open } from 'node:fs/promises';
import { join } from 'node:path';

// One bot/process, protected by NaDia's installation lock. The webhook returns
// 200 only after an atomic durable enqueue; duplicate deliveries share one key.
export class MaxInbox {
  constructor(directory) { this.directory = directory; this.tail = Promise.resolve(); }
  async init() { await mkdir(this.directory, { recursive: true, mode: 0o700 }); }
  key(update) {
    const canonical = value => Array.isArray(value) ? value.map(canonical)
      : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
    return createHash('sha256').update(JSON.stringify(canonical(update))).digest('hex');
  }
  async read(key) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid MAX inbox key');
    try { return JSON.parse(await readFile(join(this.directory, key + '.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async put(key, record) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid MAX inbox key');
    const destination = join(this.directory, key + '.json');
    const temp = destination + '.' + randomUUID() + '.tmp';
    await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true });
    await rename(temp, destination);
    if (process.platform !== 'win32') {
      const directory = await open(this.directory, 'r');
      try { await directory.sync(); } finally { await directory.close(); }
    }
  }
  enqueue(update) {
    const result = this.tail.then(async () => {
      const key = this.key(update);
      if (await this.read(key)) return { key, duplicate: true };
      await this.put(key, { state: 'pending', receivedAt: Date.now(), update });
      return { key, duplicate: false };
    });
    this.tail = result.catch(() => {});
    return result;
  }
  async records(states = ['pending']) {
    const result = [];
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const key = name.slice(0, -5);
      const record = await this.read(key);
      if (states.includes(record?.state)) result.push({ key, ...record });
    }
    return result.sort((a, b) => a.receivedAt - b.receivedAt);
  }
  async pending() { return this.records(['pending']); }
  async recover(key, { action, acknowledgeDuplicateRisk = false } = {}) {
    const record = await this.read(key);
    if (!record || !['failed', 'processing'].includes(record.state)) throw new Error('Record is not parked');
    if (action === 'discard') return this.finish(key);
    if (action !== 'retry' || !acknowledgeDuplicateRisk) throw new Error('Explicit duplicate-risk acknowledgement required');
    if (!record.update) throw new Error('Original event unavailable; resend the request');
    await this.put(key, { ...record, state: 'pending', retriedAt: Date.now() });
  }
  async finish(key) {
    // Keep a small tombstone for deduplication, but discard message content.
    await this.put(key, { state: 'done', finishedAt: Date.now() });
  }
  async prune(maxAgeMs = 7 * 86400_000) {
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const record = await this.read(name.slice(0, -5));
      if (record?.state === 'done' && Date.now() - record.finishedAt > maxAgeMs)
        await unlink(join(this.directory, name));
      else if (['processing', 'failed'].includes(record?.state) && Date.now() - record.receivedAt > maxAgeMs)
        await this.put(name.slice(0, -5), { state: 'expired', finishedAt: Date.now() });
    }
  }
}
