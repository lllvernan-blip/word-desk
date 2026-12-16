import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const executable = fileURLToPath(new URL('../sync-plugin.mjs', import.meta.url));
const files = { 'app.js': 'app', 'index.html': 'html', 'styles.css': 'css', 'content/pronunciation/sources.json': '[]', 'content/pronunciation/read-past-v1.mp3': 'pretend mp3' };
function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'worddesk-mirror-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const site = join(root, 'other-site-name'), plugin = join(root, 'other-plugin-name');
  const dd = join(site, 'dist'), pd = join(plugin, 'assets/wd'), stamp = join(plugin, 'tools', 'mirror-hashes.json');
  const cli = join(site, 'tools', 'sync-plugin.mjs');
  mkdirSync(join(site, 'tools'), { recursive:true });
  mkdirSync(join(plugin, 'tools'), { recursive:true });
  mkdirSync(join(dd, 'content/pronunciation'), { recursive:true });
  mkdirSync(join(pd, 'content/pronunciation'), { recursive:true });
  copyFileSync(executable, cli);
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name:'word-desk-dsh-plugin' }));
  for (const p of [dd,pd]) writeFileSync(join(p, 'env.js'), 'platform-specific');
  for (const [name,value] of Object.entries(files)) {
    writeFileSync(join(dd,name), value);
    writeFileSync(join(pd,name), value);
  }
  const hashes = Object.fromEntries(Object.entries(files).map(([name, x])=>[name,createHash('sha256').update(x).digest('hex')]));
  writeFileSync(stamp, JSON.stringify(hashes));
  const run = (mode, target = plugin) => spawnSync(process.execPath,[cli,mode,'--plugin-root',target],{ cwd:root, encoding:'utf8' });
  return {root,site,plugin,dd,pd,stamp,run,cli};
}

test('tracked sync finds canonical checkout from its own file and requires an explicit plugin root', (t)=>{
  const f = fixture(t);
  assert.equal(f.run('--check').status, 0);
  const bad = spawnSync(process.execPath,[f.cli,'--write'],{cwd:f.root,encoding:'utf8'});
  assert.equal(bad.status,2);
  assert.match(bad.stderr,/--plugin-root/);
});

test('source edit fails parity until --write; then both the mirror and its stamp agree', (t)=>{
  const f = fixture(t);
  writeFileSync(join(f.dd,'app.js'),'new proper canonical bytes');
  const before = readFileSync(f.stamp,'utf8');
  assert.equal(f.run('--check').status,1);
  assert.equal(readFileSync(join(f.pd,'app.js'),'utf8'),'app');
  assert.equal(readFileSync(f.stamp,'utf8'),before);
  assert.equal(f.run('--write').status,0);
  assert.equal(readFileSync(join(f.pd,'app.js'),'utf8'),'new proper canonical bytes');
  assert.notEqual(readFileSync(f.stamp,'utf8'),before);
  assert.equal(f.run('--check').status,0);
});

test('unsynchronized plugin change blocks before any otherwise eligible files are copied', (t)=>{
  const f = fixture(t);
  writeFileSync(join(f.dd,'app.js'),'valid new canonical app');
  writeFileSync(join(f.pd,'styles.css'),'private plugin edit');
  const blocked = f.run('--write');
  assert.equal(blocked.status,1);
  assert.match(blocked.stderr,/独立修改/);
  assert.equal(readFileSync(join(f.pd,'app.js'),'utf8'),'app');
  assert.equal(readFileSync(join(f.pd,'styles.css'),'utf8'),'private plugin edit');
});

test('wrong checkout, linked root, linked child and linked destination file cannot be written', (t)=>{
  const f = fixture(t);
  const wrong = f.run('--write', f.site);
  assert.match(wrong.stderr,/不能重叠/);
  const link = join(f.root,'plugin-link');
  symlinkSync(f.plugin,link,'dir');
  assert.match(f.run('--write',link).stderr,/不要用软链/);
  const moved = join(f.root,'external.css');
  writeFileSync(moved,'must remain');
  rmSync(join(f.pd,'styles.css'));
  symlinkSync(moved,join(f.pd,'styles.css'),'file');
  assert.match(f.run('--write').stderr,/不跟随软链/);
  assert.equal(readFileSync(moved,'utf8'),'must remain');
  rmSync(join(f.pd,'styles.css'));
  writeFileSync(join(f.pd,'styles.css'),'css');
  const orphan = join(f.root,'relocated-content');
  mkdirSync(orphan);
  rmSync(join(f.pd,'content'), {recursive:true, force:true});
  symlinkSync(orphan,join(f.pd,'content'),'dir');
  assert.match(f.run('--write').stderr,/不跟随软链/);
});

test('mirror has to account for every recorded source and does not delete plugin audio', (t)=>{
  const f=fixture(t);
  const extra=join(f.pd,'content/pronunciation/read-present-v1.mp3');
  writeFileSync(extra,'owned by plugin');
  assert.match(f.run('--write').stderr,/不做自动删除/);
  assert.equal(readFileSync(extra,'utf8'),'owned by plugin');
  rmSync(extra);
  const stale = JSON.parse(readFileSync(f.stamp));
  stale['unused-mirror.js']='0'.repeat(64);
  writeFileSync(f.stamp,JSON.stringify(stale));
  assert.equal(f.run('--check').status,1);
  assert.equal(f.run('--write').status,0);
  assert.equal(f.run('--check').status,0);
});
