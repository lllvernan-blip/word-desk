/* 单词翻译练习台 · 网页独立站环境适配（分片音频 + 扩展词包） */
(() => {
  'use strict';

  const PACK = {
    dir: './audio/',
    indexUrl: './audio/index.json',
    index: null,
    indexLoading: null,
    urls: new Map(),
    loading: new Map(),
    cacheName: null
  };

  const AUDIO_CACHE_PREFIX = 'wtp-audio-v';
  const AUDIO_BROKEN_KEY = 'wtp.audio.broken';
  const EXT_BASE = './content/extension/';
  const EXT_PACKS = [
    { id: 'cet46', name: '四六级', official: true },
    { id: 'kaoyan', name: '考研', official: true },
    { id: 'abroad', name: '留学（雅思·托福）', official: true },
    { id: 'gre', name: 'GRE', official: true },
    { id: 'tem8', name: '专八（近似）', official: false },
    { id: 'phd', name: '考博（近似）', official: false }
  ];

  let extWords = [];
  let extStore = {};
  let extManifest = null;
  const extBusy = new Set();
  let ctx = {};

  function audioIndexEpoch(idx) {
    if (!idx) return 1;
    return Number(idx.epoch != null ? idx.epoch : idx.v) || 1;
  }
  function audioCacheName(epoch) { return AUDIO_CACHE_PREFIX + (Number(epoch) || 1); }
  function audioCacheUrl(key) { return new URL('./audio/w/' + key, location.href).href; }
  function audioBrokenKey(key) { return audioIndexEpoch(PACK.index) + ':' + key; }

  const AUDIO_BROKEN = new Set((() => {
    try {
      const list = JSON.parse(localStorage.getItem(AUDIO_BROKEN_KEY) || '[]');
      return Array.isArray(list) ? list.filter((k) => typeof k === 'string').slice(-200) : [];
    } catch (e) { return []; }
  })());

  function markAudioBroken(key) {
    if (!key) return;
    const k = audioBrokenKey(key);
    if (AUDIO_BROKEN.has(k)) return;
    AUDIO_BROKEN.add(k);
    try { localStorage.setItem(AUDIO_BROKEN_KEY, JSON.stringify(Array.from(AUDIO_BROKEN).slice(-200))); } catch (e) {}
  }

  function hasPlayableAudio(word) {
    const key = ctx.audioKey(typeof word === 'string' ? word : (word && word.word));
    return !!(key && PACK.index && PACK.index.words && PACK.index.words[key] && !AUDIO_BROKEN.has(audioBrokenKey(key)));
  }

  function audioCacheRead(name, key) {
    if (!('caches' in window)) return Promise.resolve(null);
    return caches.open(name).then((c) => c.match(audioCacheUrl(key))).then((r) => (r ? r.arrayBuffer() : null)).catch(() => null);
  }
  function audioCacheWrite(name, key, buf) {
    if (!('caches' in window) || !buf || !buf.byteLength) return;
    try { caches.open(name).then((c) => c.put(audioCacheUrl(key), new Response(buf, { headers: { 'content-type': 'audio/mpeg' } }))).catch(() => {}); } catch (e) {}
  }
  function pruneAudioCaches(keep) {
    if (!('caches' in window)) return;
    caches.keys().then((names) => Promise.all(names.filter((n) => n.indexOf(AUDIO_CACHE_PREFIX) === 0 && n !== keep).map((n) => caches.delete(n)))).catch(() => {});
  }

  function loadIndex() {
    if (PACK.index) return Promise.resolve(PACK.index);
    if (!PACK.indexLoading) {
      PACK.indexLoading = fetch(PACK.indexUrl)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .then((d) => {
          PACK.index = d;
          PACK.indexLoading = null;
          if (d) {
            const name = audioCacheName(audioIndexEpoch(d));
            if (PACK.cacheName !== name) { PACK.cacheName = name; pruneAudioCaches(name); }
          }
          return d;
        });
    }
    return PACK.indexLoading;
  }

  function toAudioUrl(key, buf) {
    const url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
    PACK.urls.set(key, url);
    if (PACK.urls.size > 200) {
      const first = PACK.urls.keys().next();
      if (!first.done) {
        try { URL.revokeObjectURL(PACK.urls.get(first.value)); } catch (e) {}
        PACK.urls.delete(first.value);
      }
    }
    return url;
  }

  function loadAudioUrl(key) {
    if (AUDIO_BROKEN.has(audioBrokenKey(key))) return Promise.resolve(null);
    if (PACK.urls.has(key)) return Promise.resolve(PACK.urls.get(key));
    if (PACK.loading.has(key)) return PACK.loading.get(key);
    const task = (async () => {
      if (!PACK.cacheName) await loadIndex();
      const name = PACK.cacheName || audioCacheName(1);
      const cachedBuf = await audioCacheRead(name, key);
      if (cachedBuf) return toAudioUrl(key, cachedBuf);
      const idx = await loadIndex();
      const slot = idx && idx.words ? idx.words[key] : null;
      const pack = slot && idx.packs[slot[0]];
      if (!pack) return null;
      const from = slot[1];
      const to = from + slot[2] - 1;
      try {
        const res = await fetch(PACK.dir + pack, { headers: { Range: 'bytes=' + from + '-' + to } });
        if (!res.ok) return null;
        let buf = await res.arrayBuffer();
        const cr = res.headers.get('Content-Range');
        const crMatch = cr ? /bytes\s+(\d+)-(\d+)\//i.exec(cr) : null;
        let startsAt = null;
        if (res.status !== 206) startsAt = 0;
        else if (crMatch) startsAt = Number(crMatch[1]);
        else if (buf.byteLength === slot[2]) startsAt = from;
        if (startsAt === null) return null;
        const offset = from - startsAt;
        if (offset < 0 || buf.byteLength < offset + slot[2]) return null;
        buf = buf.slice(offset, offset + slot[2]);
        if (!buf || !buf.byteLength) return null;
        audioCacheWrite(audioCacheName(audioIndexEpoch(idx)), key, buf);
        return toAudioUrl(key, buf);
      } catch (e) { return null; }
    })().then((url) => { PACK.loading.delete(key); return url; }).catch(() => { PACK.loading.delete(key); return null; });
    PACK.loading.set(key, task);
    return task;
  }

  function prefetchAudio(word) {
    const key = ctx.audioKey(word);
    if (key && !PACK.urls.has(key) && !PACK.loading.has(key)) loadAudioUrl(key);
  }

  function playAudioFile(word, rate) {
    const key = ctx.audioKey(word);
    if (!key) return Promise.resolve({ ok: false, reason: 'no-file' });
    const seq = ++ctx.AUDIO.seq;
    const cached = PACK.urls.get(key);
    const playback = cached ? ctx.startAudioEl(key, cached, rate) : loadAudioUrl(key).then((url) => {
      if (seq !== ctx.AUDIO.seq) return { ok: false, reason: 'stale' };
      return url ? ctx.startAudioEl(key, url, rate) : { ok: false, reason: 'no-file' };
    });
    return playback.then((r) => {
      if (seq !== ctx.AUDIO.seq) return { ok: false, reason: 'stale' };
      if (r.ok || r.reason !== 'blocked') return r;
      return ctx.playViaWebAudio(key, rate, loadAudioUrl);
    });
  }

  async function readAudioCacheStat() {
    if (!('caches' in window)) return { count: 0, bytes: 0 };
    const names = (await caches.keys()).filter((n) => n.indexOf(AUDIO_CACHE_PREFIX) === 0);
    let count = 0;
    let bytes = 0;
    for (const n of names) {
      const c = await caches.open(n);
      for (const req of await c.keys()) {
        count++;
        const r = await c.match(req);
        if (r) try { bytes += (await r.blob()).size; } catch (e) {}
      }
    }
    return { count, bytes };
  }

  function clearMemoryAudio() {
    AUDIO_BROKEN.clear();
    try { localStorage.removeItem(AUDIO_BROKEN_KEY); } catch (e) {}
    PACK.urls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
    PACK.urls.clear();
    PACK.loading.clear();
  }

  async function clearAudioCache() {
    if (!('caches' in window)) return;
    const offline = typeof navigator.onLine === 'boolean' && !navigator.onLine;
    const msg = offline
      ? '当前处于离线状态：清理后离线将无法播放离线音频，确定清理？'
      : '清理后已缓存的词会重新按需下载，确定清理音频缓存？';
    if (!window.confirm(msg)) return;
    ctx.stopAudioFile();
    const names = (await caches.keys()).filter((n) => n.indexOf(AUDIO_CACHE_PREFIX) === 0);
    await Promise.all(names.map((n) => caches.delete(n)));
    clearMemoryAudio();
    ctx.AUDIO.els.clear();
    await ctx.refreshAudioCacheStat();
    ctx.toast('音频缓存已清理');
  }

  async function audioCoverageLine(words) {
    const keys = new Set();
    words.forEach((w) => { const k = ctx.audioKey(typeof w === 'string' ? w : (w && w.word)); if (k) keys.add(k); });
    if (!keys.size) return '';
    const idx = await loadIndex();
    if (!idx || !idx.words) return '音频命中率暂时无法统计（音频索引没加载到）。';
    let hit = 0;
    keys.forEach((k) => { if (idx.words[k]) hit++; });
    return `其中 ${hit} 个词有标准音频，其余 ${keys.size - hit} 个词这次用文字练习（不发声）。`;
  }

  function rebuildExtWords() {
    extWords = [];
    Object.keys(extStore).forEach((id) => {
      const list = extStore[id] && Array.isArray(extStore[id].words) ? extStore[id].words : [];
      list.forEach((raw) => {
        const w = ctx.makeWord(raw, 'extension');
        if (w && w.meanings.length) { w.extId = id; extWords.push(w); }
      });
    });
    ctx.saveKV('extPacks', extStore);
    ctx.invalidateLib();
  }

  function renderExtPackList() {
    const box = document.getElementById('extPackList');
    if (!box) return;
    const packs = extManifest && Array.isArray(extManifest.packs) ? extManifest.packs : [];
    box.innerHTML = EXT_PACKS.map((p) => {
      const st = extStore[p.id];
      const meta = packs.find((x) => x.id === p.id);
      const count = st && Array.isArray(st.words) ? st.words.length : (meta ? meta.count : null);
      const metaText = st ? `已加载 ${count} 词` : (count != null ? `${count.toLocaleString('en')} 词` : '未加载');
      const flag = p.official ? '' : '<span class="ep-flag">非官方大纲</span>';
      const action = extBusy.has(p.id)
        ? '<button class="btn tiny ghost" type="button" disabled>处理中…</button>'
        : st
          ? `<button class="btn tiny ghost" type="button" data-ext-action="remove" data-ext-id="${p.id}">移除</button>`
          : `<button class="btn tiny" type="button" data-ext-action="load" data-ext-id="${p.id}">加载</button>`;
      return `<div class="ext-pack-row"><span class="ep-name">${ctx.esc(p.name)}${flag}</span><span class="ep-meta">${metaText}</span>${action}</div>`;
    }).join('');
  }

  async function loadExtPack(id) {
    const pack = EXT_PACKS.find((x) => x.id === id);
    if (!pack || extBusy.has(id)) return;
    extBusy.add(id);
    renderExtPackList();
    try {
      const res = await fetch(EXT_BASE + id + '.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const words = Array.isArray(data.words) ? data.words : [];
      if (!words.length) throw new Error('词包为空');
      extStore[id] = { v: String(data.v || ''), fetchedAt: new Date().toISOString(), words };
      rebuildExtWords();
      ctx.renderAll();
      ctx.track('ext_pack_load', { id, count: words.length });
      ctx.toast(`已加载「${pack.name}」${words.length} 词`);
    } catch (e) {
      ctx.toast(`「${pack.name}」加载失败，请检查网络后重试`);
    }
    extBusy.delete(id);
    renderExtPackList();
  }

  function removeExtPack(id) {
    const pack = EXT_PACKS.find((x) => x.id === id);
    if (!pack || !extStore[id]) return;
    delete extStore[id];
    rebuildExtWords();
    ctx.renderAll();
    ctx.track('ext_pack_remove', { id });
    ctx.toast(`已移除「${pack.name}」`);
    renderExtPackList();
  }

  function initDom() {
    const grid = document.querySelector('#settingsModal .settings-grid');
    if (grid && !document.getElementById('extPackList')) {
      grid.insertAdjacentHTML('beforeend', `
        <div class="setup-field ext-packs-field">
          <span class="field-label">扩展词包</span>
          <div id="extPackList" class="ext-pack-list"><p class="hint">加载中…</p></div>
          <p class="hint">按需加载 ECDICT 分层词包，未加载不影响默认词库与离线练习；加载后与内置词合并，同名单词以内置为准。扩展词发音已随音频包提供，个别缺音频的词不出现听音卡，发音按钮改用设备自带语音。</p>
        </div>`);
    }
  }

  window.__WD_ENV = {
    mode: 'site',
    appVersion: '2026.11.12.4',
    defaultShowExamples: true,
    listenFallbackNote: '当前队列没有可播放的离线发音，听音拼写不可用',
    listenDisabledToast: '当前队列没有可播放的离线发音，已改为英译中',
    cardGatedNote: '这个词没有离线发音，本次用文字练习。',
    clearShellOnWipe: false,
    bind(c) { ctx = c; initDom(); },
    onBindEvents() {
      const box = document.getElementById('extPackList');
      if (box) {
        box.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-ext-action]');
          if (!btn) return;
          if (btn.dataset.extAction === 'load') loadExtPack(btn.dataset.extId);
          else if (btn.dataset.extAction === 'remove') removeExtPack(btn.dataset.extId);
        });
      }
    },
    onOpenSettings() {
      renderExtPackList();
      fetch(EXT_BASE + 'manifest.json', { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d) extManifest = d; renderExtPackList(); })
        .catch(() => renderExtPackList());
    },
    onLoadKV(kv) {
      if (kv.extPacks && typeof kv.extPacks === 'object' && !Array.isArray(kv.extPacks)) extStore = kv.extPacks;
      rebuildExtWords();
    },
    extraBuiltinWords: () => extWords,
    originBadgeHTML: (w) => (w.origin === 'extension'
      ? `<span class="origin-badge ext">${ctx.esc((EXT_PACKS.find((p) => p.id === w.extId) || {}).name || '扩展')}</span>`
      : ''),
    hasIndex: () => !!PACK.index,
    hasPlayableAudio,
    loadIndex,
    loadUrlWithTimeout: (key, ms) => Promise.race([loadAudioUrl(key), new Promise((r) => setTimeout(() => r(null), ms || 4000))]),
    prefetchAudio,
    playAudioFile,
    onListenDecodeFail: (key) => markAudioBroken(key),
    readAudioCacheStat,
    clearAudioCache,
    clearMemoryAudio,
    audioCoverageLine,
    extendWtp(wtp) {
      Object.defineProperties(wtp, {
        extWords: { get: () => extWords },
        extStore: { get: () => extStore },
        extManifest: { get: () => extManifest }
      });
      wtp.loadExtPack = loadExtPack;
      wtp.removeExtPack = removeExtPack;
    }
  };
})();
