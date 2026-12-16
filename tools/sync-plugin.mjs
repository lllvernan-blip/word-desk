#!/usr/bin/env node
// Canonical source is the checkout containing this script. Its mirror lives in a
// separately versioned plugin checkout; the tracked stamp guards local changes.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const usage = '用法：node tools/sync-plugin.mjs --check|--write --plugin-root <插件仓库路径>';
const [mode, rootFlag, target = '', ...rest] = process.argv.slice(2);
if (mode === '--help' && !rootFlag) { console.log(usage); }
else if (!['--check', '--write'].includes(mode) || rootFlag !== '--plugin-root' || !target || rest.length) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try { run(); }
  catch (error) { console.error('同步未完成：' + error.message); process.exitCode = 1; }
}

function within(root, candidate) {
  const rel = relative(root, candidate);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
}

// Every component below a trusted root must be a real directory or file, never
// a link. Missing leaf files may be copied; existing private edits are refused.
function checked(root, path, kind, optional = false) {
  const parts = path.split('/');
  let full = root;
  for (const [i, part] of parts.entries()) {
    full = join(full, part);
    const last = i === parts.length - 1;
    let entry;
    try { entry = lstatSync(full); }
    catch (err) { if (optional && last && err.code === 'ENOENT') return null; throw err; }
    if (!(last && kind === 'file' ? entry.isFile() : entry.isDirectory())) {
      throw Error('路径不是所需的普通文件或目录（不跟随软链）：' + full);
    }
  }
  return full;
}

function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function replace(path, bytes) {
  const temp = path + '.sync-' + randomUUID();
  writeFileSync(temp, bytes, { flag: 'wx' });
  try { renameSync(temp, path); }
  catch (err) { unlinkSync(temp); throw err; }
}

function run() {
  const source = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
  const plugin = resolve(target);
  if (realpathSync(plugin) !== plugin || !lstatSync(plugin).isDirectory()) {
    throw Error('插件仓库请传入实际目录，不要用软链');
  }
  if (within(source, plugin) || within(plugin, source)) throw Error('网页源仓与插件仓必须独立，不能重叠');
  const packageJson = JSON.parse(readFileSync(checked(plugin, 'package.json', 'file')));
  if (packageJson.name !== 'word-desk-dsh-plugin') throw Error('指定目录不是 Word Desk 插件仓库');
  checked(plugin, 'assets/wd/env.js', 'file');
  checked(source, 'dist/env.js', 'file');

  const media = 'content/pronunciation', sourceDir = 'dist', pluginDir = 'assets/wd';
  const stamps = checked(plugin, 'tools/mirror-hashes.json', 'file');
  const last = JSON.parse(readFileSync(stamps));
  if (!last || typeof last !== 'object' || Array.isArray(last)
      || !Object.values(last).every((value) => /^[0-9a-f]{64}$/.test(value))) throw Error('插件的同步校验清单不完整或格式无效');
  const inputs = readdirSync(checked(source, sourceDir + '/' + media, 'dir')).sort();
  const destMedia = checked(plugin, pluginDir + '/' + media, 'dir');
  if (!inputs.includes('sources.json') || inputs.some((name) => !/^(sources\.json|[a-z]+-[a-z]+-v[0-9]+\.mp3)$/.test(name))) {
    throw Error('义项发音目录只能放命名合规的 MP3 和来源清单');
  }
  if (readdirSync(destMedia).some((name) => !inputs.includes(name))) throw Error('插件保留了独立录音；不做自动删除');

  const files = ['app.js','index.html','styles.css', ...inputs.map((name) => media + '/' + name)];
  const next = {}, writes = [];
  for (const name of files) {
    const data = readFileSync(checked(source, sourceDir + '/' + name, 'file'));
    const output = checked(plugin, pluginDir + '/' + name, 'file', true);
    const oldHash = output ? digest(readFileSync(output)) : null;
    next[name] = digest(data);
    if (oldHash === next[name]) continue;
    if (oldHash && oldHash !== last[name]) throw Error('插件侧有独立修改，不覆盖：' + name);
    writes.push({ path: join(plugin, pluginDir, name), data });
  }
  const stampChanged = Object.keys(last).length !== files.length || files.some((file) => last[file] !== next[file]);
  if (mode === '--check') {
    if (writes.length || stampChanged) throw Error('两端存在未同步修改；请先审差异，再运行 --write');
    console.log('共享脚本、样式、页面和已校对录音逐字节一致。');
    return;
  }
  for (const { path, data } of writes) replace(path, data);
  if (stampChanged) replace(stamps, JSON.stringify(next, null, 2) + '\n');
  console.log('同步 ' + writes.length + ' 个文件；运行双端回归，核对各自 SW 版本。');
}
