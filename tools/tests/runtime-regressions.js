'use strict';
// Synthetic browser boundaries only: never opens a browser profile or real storage.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const DIST = path.resolve(__dirname, '../../dist');
const source = (name) => fs.readFileSync(path.join(DIST, name), 'utf8');

// Parse the actual markup. Unknown IDs/selectors return null, never fabricated nodes.
// This intentionally small DOM supports the selectors and insertions used by env.js.
function htmlDocument(html) {
  const root = { children: [] };
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  function parse(text, parent) {
    const stack = [parent];
    for (const match of text.matchAll(/<!--[\s\S]*?-->|<\/?([\w-]+)\b([^>]*)>/g)) {
      if (!match[1]) continue;
      const tag = match[1].toLowerCase();
      if (match[0].startsWith('</')) {
        const i = stack.findLastIndex((n) => n.tag === tag);
        if (i > 0) stack.length = i;
        continue;
      }
      const attrs = {};
      for (const a of match[2].matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1]] = a[2] ?? a[3] ?? a[4] ?? '';
      const node = { tag, attrs, children: [], parent: stack.at(-1), addEventListener() {},
        insertAdjacentHTML(where, fragment) { assert.equal(where, 'beforeend'); parse(fragment, this); },
        set innerHTML(fragment) { this.children = []; parse(fragment, this); }
      };
      node.parent.children.push(node);
      if (!voidTags.has(tag)) stack.push(node);
    }
  }
  parse(html, root);
  const all = (node) => node.children.flatMap((c) => [c, ...all(c)]);
  const matches = (n, s) => s.startsWith('#') ? n.attrs.id === s.slice(1)
    : s.startsWith('.') ? (n.attrs.class || '').split(/\s+/).includes(s.slice(1))
      : s.startsWith('[') ? Object.hasOwn(n.attrs, s.slice(1, -1)) : n.tag === s;
  const query = (selector) => selector.split(/\s+/).reduce((parents, part) => parents.flatMap((p) => all(p).filter((n) => matches(n, part))), [root]);
  return { getElementById: (id) => query('#' + id)[0] || null, querySelector: (s) => query(s)[0] || null, querySelectorAll: query };
}

function storageWorld({ locks = true } = {}) {
  const data = new Map();
  let queue = Promise.resolve();
  const world = { now: 1700000000000, data, lockEntries: 0, failWrite: null, failRead: null };
  world.localStorage = {
    getItem(k) { if (world.failRead === k) throw new Error('read failed'); return data.get(k) ?? null; },
    setItem(k, v) { if (world.failWrite === k) throw new Error('quota exceeded'); data.set(k, String(v)); },
    removeItem(k) { data.delete(k); }
  };
  if (locks) world.locks = { request(name, fn) {
    const next = queue.then(async () => {
      world.lockEntries++; world.inLock = true;
      try { return await fn(); } finally { world.inLock = false; }
    });
    queue = next.catch(() => {});
    return next;
  } };
  return world;
}
// Minimal transaction boundary with delayed commit/abort and shared synthetic data.
// Application DB methods remain real; only the browser IndexedDB API is replaced.
function enableIDB(world) {
  world.rows = { kv: new Map(), srs: new Map(), userWords: new Map(), events: new Map() };
  let queue = Promise.resolve();
  const db = { transaction(store, mode) {
    let aborted = false, action;
    const request = {};
    const tx = { abort() { aborted = true; queueMicrotask(() => tx.onabort?.()); }, objectStore() {
      return Object.fromEntries(['getAll', 'put', 'delete', 'clear'].map((kind) => [kind, (value) => {
        action = { kind, value: value === undefined ? value : structuredClone(value) };
        return request;
      }]));
    } };
    const run = queue.then(async () => {
      await world.beforeTx?.({ store, mode, action });
      if (aborted) return;
      if (world.failTx?.({ store, mode, action })) { tx.error = new Error('injected IDB failure'); tx.abort(); return; }
      request.result = action.kind === 'getAll' ? structuredClone(Array.from(world.rows[store].values())) : undefined;
      request.onsuccess?.();
      if (aborted) return;
      const { kind, value } = action;
      if (kind === 'put') world.rows[store].set(value.key || value.lower || value.word || value.id, value);
      if (kind === 'delete') world.rows[store].delete(value);
      if (kind === 'clear') world.rows[store].clear();
      tx.oncomplete?.();
    });
    queue = run.catch(() => {});
    return tx;
  } };
  world.indexedDB = { open() { const req = { result: db }; queueMicrotask(() => req.onsuccess?.()); return req; } };
  return world;
}
let nextPage = 0;
async function appHarness(world = storageWorld()) {
  const listeners = {}, timers = new Map();
  let timerID = 0;
  const ui = { toast: { textContent: '', classList: { add() {}, remove() {} } }, storageNotice: {} };
  const context = vm.createContext({ console, URL, URLSearchParams, structuredClone,
    Date: class extends Date { static now() { return world.now; } },
    crypto: { randomUUID: () => 'page-' + (++nextPage) },
    localStorage: world.localStorage, indexedDB: world.indexedDB, navigator: { locks: world.locks },
    document: { getElementById: (id) => ui[id] || null },
    location: { href: 'https://example.test/word-desk/', origin: 'https://example.test', protocol: 'https:' },
    setTimeout: (fn, ms) => { timers.set(++timerID, { fn, ms }); return timerID; }, clearTimeout: (id) => timers.delete(id),
    addEventListener(name, fn) { (listeners[name] ||= []).push(fn); }, dispatchEvent() {},
    RAW_WORDS: ['abandon|放弃|v.'], BUILTIN_VERSION: 'fixture', AFFIX_INFO: {}, ROOT_DATA: { version: 'old', roots: {}, words: {} },
    fetch: async () => ({ ok: false })
  });
  context.window = context;
  // Expose closure functions in the test bundle only; production has no test hooks.
  const entry = 'init().catch(showInitError);';
  assert.ok(source('app.js').includes(entry));
  vm.runInContext(source('app.js').replace(entry, `window.testApp = {
    DB, ensureWriter, releaseWriterLease, loadState, saveKV, flushKV, saveSrs, flushPendingSrs,
    buildProgressPayload, applyBackup, parseBackup, refreshRemoteContent, loadRootContent, showStorageNotice,
    get pendingKV() { return pendingKV; }, get pendingSrs() { return pendingSrs; },
    get srsMap() { return srsMap; }, get settings() { return settings; }, get daily() { return daily; },
    get userWords() { return userWords; }, get stats() { return stats; }
  };`), context);
  await context.testApp.loadState();
  return { app: context.testApp, world, context, ui, emit: (name, e) => (listeners[name] || []).forEach((fn) => fn(e)),
    async tick(ms) { world.now += ms; const ready = Array.from(timers).filter(([, t]) => t.ms <= ms); for (const [id, t] of ready) { timers.delete(id); await t.fn(); } }
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function workerHarness(fetchImpl, openGate = Promise.resolve()) {
  const handlers = {}, entries = new Map();
  const key = (req) => new URL(typeof req === 'string' ? req : req.url, 'https://example.test/word-desk/').href;
  const cache = { async put(req, response) { entries.set(key(req), await response.text()); } };
  const context = vm.createContext({ URL, Request, Response, fetch: fetchImpl,
    self: { location: { origin: 'https://example.test' }, addEventListener: (name, fn) => { handlers[name] = fn; } },
    caches: { open: async () => { await openGate; return cache; }, match: async (req) => entries.has(key(req)) ? new Response(entries.get(key(req))) : undefined }
  });
  vm.runInContext(source('sw.js'), context);
  function request(url, opts = {}) {
    const waits = [];
    const event = { request: { url: key(url), headers: new Headers(opts.headers), method: 'GET', mode: opts.mode || 'cors' },
      waitUntil(p) { waits.push(p); }, respondWith(p) { this.response = p; } };
    handlers.fetch(event);
    return { event, waits, finish: async () => { for (let i = 0; i < waits.length; i++) await waits[i]; } };
  }
  return { entries, request, key };
}

test('SW: network response can be consumed before delayed cache open', async () => {
  const gate = deferred();
  const sw = workerHarness(async () => new Response('fresh'), gate.promise);
  const request = sw.request('./app.js');
  assert.equal(await (await request.event.response).text(), 'fresh');
  gate.resolve();
  await request.finish();
  assert.equal(sw.entries.get(sw.key('./app.js')), 'fresh', 'cloned response is written after caller consumes original');
  assert.ok(request.waits.length > 0, 'write lifetime belongs to fetch event');
});

test('SW: stale-while-revalidate is held alive by fetch event', async () => {
  const net = deferred();
  const sw = workerHarness(() => net.promise);
  sw.entries.set(sw.key('./words.js'), 'old');
  const request = sw.request('./words.js');
  assert.equal(await (await request.event.response).text(), 'old');
  net.resolve(new Response('updated'));
  await request.finish();
  assert.equal(sw.entries.get(sw.key('./words.js')), 'updated');
});

test('SW: first offline query navigation falls back to cached index', async () => {
  const sw = workerHarness(async () => { throw new Error('offline'); });
  sw.entries.set(sw.key('./index.html'), 'offline shell');
  const request = sw.request('./?action=review', { mode: 'navigate' });
  assert.equal(await (await request.event.response).text(), 'offline shell');
});

test('SW: HTTP 503 falls back to cache without replacing it', async () => {
  const sw = workerHarness(async () => new Response('unavailable', { status: 503 }));
  sw.entries.set(sw.key('./app.js'), 'cached app');
  const request = sw.request('./app.js');
  assert.equal(await (await request.event.response).text(), 'cached app');
  await request.finish();
  assert.equal(sw.entries.get(sw.key('./app.js')), 'cached app');
});

test('SW: Range bypass and cached audio pack responses remain available', async () => {
  const sw = workerHarness(async () => { throw new Error('offline'); });
  const range = sw.request('./audio/pack-00.bin', { headers: { range: 'bytes=0-100' } });
  assert.equal(range.event.response, undefined);
  sw.entries.set(sw.key('./audio/pack-00.bin'), 'pack');
  const pack = sw.request('./audio/pack-00.bin');
  assert.equal(await (await pack.event.response).text(), 'pack');
  await pack.finish();
});

test('content: repeated update checks use bounded keys and no-cache freshness', async () => {
  const { app, context, world } = await appHarness();
  const requests = [];
  context.fetch = async (url, options) => { requests.push([String(url), options.cache]); return { ok: false }; };
  await app.refreshRemoteContent();
  await app.loadRootContent('new-version');
  world.now++;
  await app.refreshRemoteContent();
  await app.loadRootContent('new-version');
  assert.equal(new Set(requests.map(([url]) => url)).size, 2, 'manifest and roots each have one cache key');
  assert.ok(requests.every(([, cache]) => cache === 'no-cache'));
});

for (const method of ['put', 'del', 'clear']) test('writer: DB.' + method + ' rejects rather than reporting a skipped write as success', async () => {
  const { app, world } = await appHarness();
  assert.equal(app.ensureWriter(), true);
  world.data.set('wtp.ls.writer', JSON.stringify({ id: 'other', at: world.now }));
  await assert.rejects(app.DB[method]('srs', method === 'put' ? { word: 'abandon' } : 'abandon'), /writer|只读|刷新/i);
});

test('writer: failed backup restore preserves pending edits and never rolls back another page', async () => {
  const { app, world } = await appHarness();
  app.ensureWriter();
  app.saveKV('settings', { dailyNew: 4 });
  const fresh = JSON.stringify({ settings: { key: 'settings', value: { dailyNew: 12 } } });
  world.data.set('wtp.ls.kv', fresh);
  world.data.set('wtp.ls.writer', JSON.stringify({ id: 'other', at: world.now }));
  await assert.rejects(app.applyBackup(app.parseBackup({ app: 'word-desk', data: {} })), /writer|只读|刷新/i);
  assert.equal(world.data.get('wtp.ls.kv'), fresh);
  assert.equal(app.pendingKV.settings.dailyNew, 4);
});

for (const scenario of ['yielded', 'expired-own', 'missed-storage-event', 'released']) test('writer: stale page cannot reclaim after ' + scenario, async () => {
  const { app, world } = await appHarness();
  app.ensureWriter();
  app.saveKV('settings', { dailyNew: 4 });
  if (scenario === 'yielded') {
    world.data.set('wtp.ls.writer', JSON.stringify({ id: 'other', at: world.now }));
    assert.equal(app.ensureWriter(), false);
    world.data.delete('wtp.ls.writer');
  } else if (scenario === 'expired-own') world.now += 20001;
  else if (scenario === 'missed-storage-event') world.data.set('wtp.ls.writer', JSON.stringify({ id: 'other', at: world.now - 30000 }));
  else app.releaseWriterLease();
  assert.equal(await app.flushKV(), false, 'old snapshot requires explicit refresh');
  assert.equal(app.pendingKV.settings.dailyNew, 4, 'pending batch is retained');
  const record = { word: 'abandon', reps: 7, history: [] };
  app.srsMap.abandon = record;
  assert.equal(await app.saveSrs(record), false);
  assert.ok(app.pendingSrs.has('abandon'), 'unsaved review remains exportable');
  assert.equal(world.data.get('wtp.ls.srs'), undefined);
  const backup = await app.buildProgressPayload();
  assert.equal(backup.data.srs.find((r) => r.word === 'abandon').reps, 7, 'read-only page can still export its unsaved review');
});

test('writer: storage event invalidates generation even if lease is restored before next write', async () => {
  const { app, world, emit } = await appHarness();
  app.ensureWriter();
  const own = world.data.get('wtp.ls.writer');
  emit('storage', { key: 'wtp.ls.writer', newValue: JSON.stringify({ id: 'other', at: world.now }) });
  world.data.set('wtp.ls.writer', own);
  await assert.rejects(app.DB.put('srs', { word: 'abandon' }), /writer|只读|刷新/i);
});

test('writer: queued storage operations recheck ownership inside Web Lock', async () => {
  const world = storageWorld();
  const { app } = await appHarness(world);
  app.ensureWriter();
  const gate = deferred(), entered = deferred();
  const hold = world.locks.request('wtp.db.v3.storage', async () => { entered.resolve(); await gate.promise; });
  await entered.promise;
  const write = app.DB.put('srs', { word: 'abandon', reps: 1 });
  const result = assert.rejects(write, /writer|只读|刷新/i);
  world.data.set('wtp.ls.writer', JSON.stringify({ id: 'other', at: world.now }));
  gate.resolve();
  await hold;
  await result;
  assert.equal(world.data.get('wtp.ls.srs'), undefined);
});

test('writer: visible page renews its lease while the learner thinks, without reclaiming an expired lease', async () => {
  const page = await appHarness();
  for (let i = 0; i < 6; i++) await page.tick(5000);
  await page.app.DB.put('srs', { word: 'abandon', reps: 1 });
  assert.equal(JSON.parse(page.world.data.get('wtp.ls.srs')).abandon.reps, 1);
  // A throttled-but-visible page still owns its lease (no other writer appeared), so the
  // next heartbeat renews it instead of giving up; the gap alone must not lose the page.
  await page.tick(20001);
  await page.app.DB.put('srs', { word: 'abandon', reps: 2 });
  assert.equal(JSON.parse(page.world.data.get('wtp.ls.srs')).abandon.reps, 2);
});

test('writer: a page that already lost the lease cannot renew it back', async () => {
  const page = await appHarness();
  page.app.ensureWriter();
  const own = page.world.data.get('wtp.ls.writer');
  page.emit('storage', { key: 'wtp.ls.writer', newValue: JSON.stringify({ id: 'other', at: page.world.now }) });
  // The old snapshot's lease is put back; it still must not become writable again.
  page.world.data.set('wtp.ls.writer', own);
  page.context.document.hidden = false;
  page.emit('visibilitychange');
  await assert.rejects(page.app.DB.put('srs', { word: 'abandon' }), /只读|刷新/);
});

test('writer: returning to a visible tab renews its own lease and keeps writing', async () => {
  const page = await appHarness();
  page.app.ensureWriter();
  // Hidden tabs get their timers throttled, so the heartbeat cannot renew for 26s.
  page.context.document.hidden = true;
  page.emit('visibilitychange');
  await page.tick(26000);
  page.context.document.hidden = false;
  page.emit('visibilitychange');
  await page.app.DB.put('srs', { word: 'abandon', reps: 3 });
  assert.equal(JSON.parse(page.world.data.get('wtp.ls.srs')).abandon.reps, 3);
});

test('writer: returning to a visible tab does not reclaim a lease another page holds', async () => {
  const page = await appHarness();
  page.app.ensureWriter();
  page.world.data.set('wtp.ls.writer', JSON.stringify({ id: 'other', at: page.world.now }));
  page.context.document.hidden = false;
  page.emit('visibilitychange');
  await assert.rejects(page.app.DB.put('srs', { word: 'abandon' }), /只读|刷新/);
});

test('writer: single-page fallback without Web Locks saves and discloses limitation', async () => {
  const { app, world, ui } = await appHarness(storageWorld({ locks: false }));
  await app.DB.put('srs', { word: 'abandon', reps: 1 });
  assert.equal(JSON.parse(world.data.get('wtp.ls.srs')).abandon.reps, 1);
  app.showStorageNotice();
  assert.match(ui.storageNotice.textContent, /一个窗口|单窗口/);
});

test('backup: quota failure exports newest pending reviews by word without clearing them', async () => {
  const { app, world } = await appHarness();
  await app.DB.put('srs', { word: 'abandon', reps: 1, history: [] });
  world.failWrite = 'wtp.ls.srs';
  const latest = { word: 'abandon', reps: 7, history: [{ rating: 4 }] };
  app.srsMap.abandon = latest;
  assert.equal(await app.saveSrs(latest), false);
  app.srsMap.example = { word: 'example', reps: 2, history: [] };
  assert.equal(await app.saveSrs(app.srsMap.example), false);
  const payload = await app.buildProgressPayload();
  assert.deepEqual(Array.from(payload.data.srs, (r) => [r.word, r.reps]).sort(), [['abandon', 7], ['example', 2]]);
  assert.equal(payload.summary.srsRecords, 2);
  assert.equal(app.pendingSrs.size, 2);
  payload.data.srs[0].history.push({ rating: 1 });
  assert.equal(latest.history.length, 1, 'export does not alias live review history');
});

test('backup: returned payload is a deep snapshot of all in-memory progress', async () => {
  const { app } = await appHarness();
  app.daily['2026-01-01'] = { reviews: 2 };
  app.userWords.push({ word: 'Sample', meanings: ['示例'], examples: ['An example.'] });
  const payload = await app.buildProgressPayload();
  app.daily['2026-01-01'].reviews = 9;
  app.userWords[0].meanings.push('变化');
  assert.equal(payload.data.daily['2026-01-01'].reviews, 2);
  assert.deepEqual(Array.from(payload.data.userWords[0].meanings), ['示例']);
});

for (const mode of ['unreadable', 'malformed']) test('backup: ' + mode + ' storage rejects export instead of producing an empty backup', async () => {
  const { app, world } = await appHarness();
  if (mode === 'unreadable') world.failRead = 'wtp.ls.srs';
  else world.data.set('wtp.ls.srs', '{corrupt');
  await assert.rejects(app.buildProgressPayload());
});

test('backup: waits for queued writes before taking its storage snapshot', async () => {
  const world = storageWorld();
  const { app } = await appHarness(world);
  const gate = deferred(), entered = deferred();
  const hold = world.locks.request('wtp.db.v3.storage', async () => { entered.resolve(); await gate.promise; });
  await entered.promise;
  const write = app.DB.put('srs', { word: 'queued', reps: 3 });
  const exported = app.buildProgressPayload();
  gate.resolve();
  await hold;
  await write;
  const payload = await exported;
  assert.equal(payload.data.srs.find((r) => r.word === 'queued')?.reps, 3);
});

test('IDB: lease expiration aborts delayed write; refreshed page waits on actual storage lock', async () => {
  const world = enableIDB(storageWorld());
  const first = await appHarness(world);
  const gate = deferred(), entered = deferred();
  world.beforeTx = async ({ mode }) => { if (mode === 'readwrite') { entered.resolve(); await gate.promise; } };
  const oldWrite = first.app.saveSrs({ word: 'abandon', reps: 1 });
  await entered.promise;
  world.now += 20001;
  let loaded = false;
  const freshPage = appHarness(world).then((page) => { loaded = true; return page; });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(loaded, false, 'new page cannot load a snapshot while old storage work holds the lock');
  gate.resolve();
  assert.equal(await oldWrite, false);
  const fresh = await freshPage;
  await fresh.app.DB.put('srs', { word: 'abandon', reps: 9 });
  await assert.rejects(first.app.DB.put('srs', { word: 'abandon', reps: 2 }));
  assert.equal(world.rows.srs.get('abandon').reps, 9);
  assert.equal(first.app.pendingSrs.size, 1);
});

test('IDB: ownership is rechecked before retrying a failed transaction', async () => {
  const world = enableIDB(storageWorld());
  const { app } = await appHarness(world);
  let attempts = 0;
  world.failTx = ({ mode }) => {
    if (mode !== 'readwrite') return false;
    attempts++;
    world.data.set('wtp.ls.writer', JSON.stringify({ id: 'other', at: world.now }));
    return true;
  };
  await assert.rejects(app.DB.put('srs', { word: 'abandon', reps: 1 }));
  assert.equal(attempts, 1);
  assert.equal(world.rows.srs.size, 0);
});

test('IDB: strict backup read failure cannot fall back to an empty localStorage store', async () => {
  const world = enableIDB(storageWorld());
  const { app } = await appHarness(world);
  await app.DB.put('srs', { word: 'abandon', reps: 4 });
  world.failTx = ({ store, mode }) => store === 'srs' && mode === 'readonly';
  await assert.rejects(app.buildProgressPayload(), /injected IDB failure/);
});

test('IDB: reviews arriving during export are merged from the same in-memory snapshot', async () => {
  const world = enableIDB(storageWorld());
  const { app } = await appHarness(world);
  await app.DB.put('srs', { word: 'abandon', reps: 1 });
  const gate = deferred(), entered = deferred();
  world.beforeTx = async ({ store, mode }) => { if (store === 'srs' && mode === 'readonly') { entered.resolve(); await gate.promise; } };
  const exported = app.buildProgressPayload();
  await entered.promise;
  const record = { word: 'abandon', reps: 2, history: [{ rating: 3 }] };
  app.srsMap.abandon = record;
  const save = app.saveSrs(record);
  app.daily['2026-01-01'] = { reviews: 2 };
  gate.resolve();
  const payload = await exported;
  assert.equal(payload.data.srs[0].reps, 2);
  assert.equal(payload.data.daily['2026-01-01'].reviews, 2);
  record.history.push({ rating: 1 });
  assert.equal(payload.data.srs[0].history.length, 1);
  assert.equal(await save, true);
});

test('IDB: successful backup restore persists merged progress before reporting success', async () => {
  const world = enableIDB(storageWorld());
  const { app, ui } = await appHarness(world);
  const backup = app.parseBackup({ app: 'word-desk', data: {
    blocked: ['sample'], userWords: [{ word: 'sample', meaning: '示例' }],
    srs: [{ word: 'sample', reps: 3, lastReview: 123, state: 'review' }], settings: { dailyNew: 4 }
  } });
  await app.applyBackup(backup);
  assert.equal(world.rows.userWords.get('sample').lower, 'sample');
  assert.equal(world.rows.srs.get('sample').reps, 3);
  assert.equal(world.rows.kv.get('settings').value.dailyNew, 4);
  assert.equal(world.rows.kv.get('blocked').value[0], 'sample');
  assert.match(ui.toast.textContent, /恢复完成/);
});

test('IDB: restore loses lease midway and must not roll back another page data', async () => {
  const world = enableIDB(storageWorld());
  const { app } = await appHarness(world);
  world.beforeTx = ({ store, mode }) => {
    if (store === 'userWords' && mode === 'readwrite') {
      world.data.set('wtp.ls.writer', JSON.stringify({ id: 'other', at: world.now }));
      world.rows.kv.set('blocked', { key: 'blocked', value: ['newer-page'] });
    }
  };
  const backup = app.parseBackup({ app: 'word-desk', data: { blocked: ['old-backup'], userWords: [{ word: 'sample', meaning: '示例' }] } });
  await assert.rejects(app.applyBackup(backup));
  assert.deepEqual(world.rows.kv.get('blocked').value, ['newer-page']);
  assert.equal(world.rows.userWords.size, 0);
});

test('IDB: a retry batch must not overwrite a newer review of a later word', async () => {
  const world = enableIDB(storageWorld());
  const { app } = await appHarness(world);
  world.failTx = ({ mode }) => mode === 'readwrite';
  await app.saveSrs({ word: 'first', reps: 1 });
  await app.saveSrs({ word: 'later', reps: 1 });
  world.failTx = null;
  const gate = deferred(), entered = deferred();
  world.beforeTx = async ({ action }) => { if (action.value?.word === 'first') { entered.resolve(); await gate.promise; } };
  const flush = app.flushPendingSrs();
  await entered.promise;
  const newest = app.saveSrs({ word: 'later', reps: 9 });
  gate.resolve();
  await Promise.all([flush, newest]);
  assert.equal(world.rows.srs.get('later').reps, 9);
  assert.equal(app.pendingSrs.size, 0);
});

test('IDB: concurrent KV flushes cannot overwrite a newer later-key batch', async () => {
  const world = enableIDB(storageWorld());
  const { app } = await appHarness(world);
  app.saveKV('first', 1); app.saveKV('later', 1);
  const gate = deferred(), entered = deferred();
  world.beforeTx = async ({ action }) => { if (action.value?.key === 'first') { entered.resolve(); await gate.promise; } };
  const flush = app.flushKV();
  await entered.promise;
  app.saveKV('later', 9);
  const newest = app.flushKV();
  gate.resolve();
  await Promise.all([flush, newest]);
  assert.equal(world.rows.kv.get('later').value, 9);
});

test('DOM: real settings markup mounts all six extension packs exactly once', () => {
  const document = htmlDocument(source('index.html'));
  assert.equal(document.getElementById('extPackList'), null);
  assert.equal(document.getElementById('not-a-real-id'), null);
  const ctx = vm.createContext({ document, window: {}, Map, Set });
  vm.runInContext(source('env.js'), ctx);
  const env = ctx.window.__WD_ENV;
  env.bind({ esc: (s) => s });
  assert.ok(document.querySelector('#settingsModal .settings-grid .ext-pack-list'), 'extension list mounts inside the actual settings grid');
  env.bind({ esc: (s) => s });
  assert.equal(document.querySelectorAll('#extPackList').length, 1);
  ctx.fetch = async () => ({ ok: false });
  env.onOpenSettings();
  assert.deepEqual(document.querySelectorAll('#extPackList [data-ext-id]').map((n) => n.attrs['data-ext-id']), ['cet46', 'kaoyan', 'abroad', 'gre', 'tem8', 'phd']);
});
