#!/usr/bin/env python3
"""Zero-dependency JS runtime test runner for word-desk.

Runs real dist/ scripts (words.js, words-core.js, roots-data.js, app.js)
plus pure-logic assertions inside Node (if installed) or macOS Safari JSC.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")
JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"


def find_js_engine():
    node = shutil.which("node")
    if node:
        return ("node", node)
    if os.path.isfile(JSC) and os.access(JSC, os.X_OK):
        return ("jsc", JSC)
    sys.exit("FAIL: neither node nor macOS jsc found")


def load_dist_json_map():
    files = {
        "./content/manifest.json": "content/manifest.json",
        "./content/roots.json": "content/roots.json",
        "./content/sensitive.json": "content/sensitive.json",
        "./content/examples.json": "content/examples.json",
        "./content/words-extra.json": "content/words-extra.json",
        "./content/extension/manifest.json": "content/extension/manifest.json",
        "./audio/index.json": "audio/index.json",
    }
    out = {}
    for url, rel in files.items():
        path = os.path.join(DIST, rel)
        if os.path.isfile(path):
            with open(path, encoding="utf-8") as f:
                out[url] = f.read()
    return out


def extract_fsrs_source(app_src):
    m = re.search(
        r"(const FSRS = \(\(\) => \{[\s\S]*?\}\)\(\);)",
        app_src,
    )
    if not m:
        raise RuntimeError("Cannot locate const FSRS block in dist/app.js")
    return m.group(1)


def extract_affix_helpers(app_src):
    m = re.search(
        r"(function splitAffixes\(w\) \{[\s\S]*?return \{ prefix: prefix \? \[prefix\] : \[\], suffix: suffix \? \[suffix\] : \[\], stem: w\.word\.slice\(start, end\) \};\n\})",
        app_src,
    )
    if not m:
        raise RuntimeError("Cannot locate splitAffixes in dist/app.js")
    return m.group(1)


def build_harness(dist_files, fsrs_src, split_affixes_src, test_src):
    parts = [
        """
(function () {
  const g = typeof globalThis !== 'undefined' ? globalThis : this;
  g.__PRINT__ = typeof print === 'function' ? print : (...args) => console.log(...args);

  // Deterministic timers
  let nextTimerId = 1;
  const timers = new Map();
  g.setTimeout = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms: Number(ms) || 0 });
    return id;
  };
  g.clearTimeout = (id) => { timers.delete(id); };
  g.__drainTimers = (maxTicks = 40) => {
    for (let i = 0; i < maxTicks && timers.size > 0; i++) {
      const entries = Array.from(timers.entries()).sort((a, b) => a[1].ms - b[1].ms);
      const [id, item] = entries[0];
      timers.delete(id);
      if (typeof item.fn === 'function') item.fn();
    }
  };

  // Minimal DOM & Web APIs for dist/app.js boot
  const lsStore = new Map();
  g.localStorage = {
    getItem(k) { return lsStore.has(k) ? lsStore.get(k) : null; },
    setItem(k, v) { lsStore.set(String(k), String(v)); },
    removeItem(k) { lsStore.delete(k); },
    clear() { lsStore.clear(); }
  };

  function makeClassList() {
    const set = new Set();
    return {
      add(...xs) { xs.forEach((x) => set.add(x)); },
      remove(...xs) { xs.forEach((x) => set.delete(x)); },
      toggle(x, force) {
        if (force === undefined) {
          if (set.has(x)) { set.delete(x); return false; }
          set.add(x); return true;
        }
        if (force) set.add(x); else set.delete(x);
        return !!force;
      },
      contains(x) { return set.has(x); }
    };
  }

  function makeEl(id, tag) {
    const el = {
      id: id || '',
      tagName: (tag || 'DIV').toUpperCase(),
      style: {},
      dataset: {},
      attributes: {},
      children: [],
      hidden: false,
      disabled: false,
      value: '',
      checked: false,
      textContent: '',
      innerHTML: '',
      title: '',
      classList: makeClassList(),
      addEventListener() {},
      removeEventListener() {},
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] || null; },
      appendChild(c) { this.children.push(c); return c; },
      remove() {},
      focus() {},
      blur() {},
      click() {},
      // 假 DOM 没有祖先链，和 querySelector 一样回一个占位元素，别让 closest 返回 null 把初始化打断
      closest() { return makeEl('', 'DIV'); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      insertAdjacentHTML() {},
      getBoundingClientRect() { return { top: 0, left: 0, width: 390, height: 40 }; }
    };
    return el;
  }

  const domCache = new Map();
  const docEl = makeEl('', 'HTML');
  const bodyEl = makeEl('', 'BODY');
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    hidden: false,
    readyState: 'complete',
    activeElement: null,
    getElementById(id) {
      if (!domCache.has(id)) domCache.set(id, makeEl(id));
      return domCache.get(id);
    },
    querySelector(sel) {
      if (sel && sel.startsWith('#')) return this.getElementById(sel.slice(1));
      return makeEl('', 'DIV');
    },
    querySelectorAll() { return []; },
    createElement(tag) { return makeEl('', tag); },
    addEventListener() {}
  };

  g.window = g;
  g.location = { href: 'https://example.test/word-desk/', origin: 'https://example.test', search: '' };
  g.navigator = { userAgent: 'WordDeskTestRunner/1.0', onLine: true };
  g.history = { replaceState() {}, pushState() {} };
  g.matchMedia = () => ({ matches: false, addEventListener() {} });
  g.addEventListener = () => {};
  g.removeEventListener = () => {};
  g.scrollTo = () => {};
  g.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  g.crypto = {
    randomUUID() { return 'test-uuid-' + Math.random().toString(16).slice(2); }
  };
  g.Blob = function Blob(parts, opts) { this.parts = parts; this.type = (opts && opts.type) || ''; this.size = String(parts.join('')).length; };
  g.URL = class URLPoly {
    constructor(url, base) {
      const s = String(url);
      if (/^https?:\/\//.test(s)) {
        this.href = s;
      } else {
        const b = String(base || 'https://example.test/word-desk/');
        const root = b.replace(/[^/]*$/, '');
        this.href = root + s.replace(/^\.\//, '');
      }
      const m = /^(https?:)\/\/([^/]+)(\/.*)?$/.exec(this.href);
      this.protocol = m ? m[1] : 'https:';
      this.origin = m ? (m[1] + '//' + m[2]) : 'https://example.test';
      this.pathname = m ? (m[3] || '/') : '/';
    }
    static createObjectURL() { return 'blob:test'; }
    static revokeObjectURL() {}
  };
  g.URLSearchParams = class URLSearchParamsPoly {
    constructor(q) {
      this.map = new Map();
      String(q || '').replace(/^\?/, '').split('&').filter(Boolean).forEach((kv) => {
        const i = kv.indexOf('=');
        const k = decodeURIComponent(i >= 0 ? kv.slice(0, i) : kv);
        const v = decodeURIComponent(i >= 0 ? kv.slice(i + 1) : '');
        this.map.set(k, v);
      });
    }
    get(k) { return this.map.has(k) ? this.map.get(k) : null; }
  };

  const FIXTURES = """ + json.dumps(dist_files, ensure_ascii=False) + """;
  g.fetch = async (url) => {
    const raw = String(url);
    const key = raw.startsWith('./') ? raw : './' + raw.replace(/^https?:\/\/[^/]+\/word-desk\//, '');
    if (Object.prototype.hasOwnProperty.call(FIXTURES, key)) {
      const body = FIXTURES[key];
      return {
        ok: true,
        status: 200,
        headers: { get() { return null; } },
        async json() { return JSON.parse(body); },
        async text() { return body; }
      };
    }
    return { ok: false, status: 404, headers: { get() { return null; } }, async json() { return {}; } };
  };
})();
"""
    ]

    for rel in ("words.js", "words-core.js", "roots-data.js", "env.js", "app.js"):
        with open(os.path.join(DIST, rel), encoding="utf-8") as f:
            parts.append(f.read())

    # Expose pure FSRS and splitAffixes explicitly for direct unit testing
    parts.append(
        "\n;(function(){\n"
        + fsrs_src
        + "\n"
        + split_affixes_src
        + "\nwindow.__WTP_PURE__ = { FSRS, splitAffixes };\n})();\n"
    )
    parts.append(test_src)
    return "\n".join(parts)


def main():
    kind, binary = find_js_engine()
    dist_files = load_dist_json_map()
    with open(os.path.join(DIST, "app.js"), encoding="utf-8") as f:
        app_src = f.read()
    with open(os.path.join(ROOT, "tools", "tests", "core-smoke.js"), encoding="utf-8") as f:
        test_src = f.read()

    fsrs_src = extract_fsrs_source(app_src)
    split_affixes_src = extract_affix_helpers(app_src)
    bundle = build_harness(dist_files, fsrs_src, split_affixes_src, test_src)

    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
        tf.write(bundle)
        tmp = tf.name

    try:
        r = subprocess.run([binary, tmp], capture_output=True, text=True, timeout=30)
        if r.stdout:
            print(r.stdout.rstrip())
        if r.stderr:
            print(r.stderr.rstrip(), file=sys.stderr)
        if r.returncode:
            sys.exit(r.returncode)
    finally:
        os.unlink(tmp)

    if kind != "node":
        sys.exit("FAIL: Node is required for DOM, Service Worker and storage fault-injection tests")
    regression = os.path.join(ROOT, "tools", "tests", "runtime-regressions.js")
    r = subprocess.run([binary, "--test", regression], timeout=30)
    sys.exit(r.returncode)


if __name__ == "__main__":
    main()