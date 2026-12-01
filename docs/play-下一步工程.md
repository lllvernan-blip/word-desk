# word-desk · 下一步工程方案

> 基线：`HEAD` = `8e9849d`，SW `wtp-shell-v68`，app.js 5606 行。
> 约束：只改 `dist/` 与 `tools/`；改静态资源必须递增 `wtp-shell-vNN`；**不 `git add -A`**，不提交、不发布，除非负责人明确下令。
> 本文件是给执行者的工程切片，不替代 `docs/版本规划.md`。
> 2026-11-28 对照仓库更新：采纳 Gemini Red Team 里站得住的否决，修正两处与代码不符的说法，下一步仍是 D → E，不从拆 `src/`、加构建或上 Playwright 开始。

---

## 0. 结论（2026-11-28）

后面这几条路不要走，仓库里已经有硬反例：

- 不要把生产环境拆成多个未打包 ESM 直接发布。`dist/sw.js` 里 `app.js` 是网络优先、失败回退缓存；单文件更新是原子的，多文件在弱网下会新旧混跑，还可能写坏 `wtp.db.v3`。
- 不要转 Opus，也不要按考试包拆音频。当前 `dist/audio/index.json` 为 `v: 2`，73 个分片、14,451 词、合计 65.10 MB，平均 **4.61 KB/词**；iOS Safari 在异步 Range 请求后靠 `decodeAudioData` 兜底，换 Opus 会废掉离线听音。扩展包词表高度重叠（`tem8` = `kaoyan` ∪ `abroad`，`phd` = `tem8` ∪ `gre`），按包拆会把同一段字节存多份。
- 不要做 WebDAV / Gist + 事件溯源同步。浏览器会撞上 WebDAV 的 CORS；全量事件流会撑破 `localStorage` 降级路径（`CONFIG.maxEvents` 已限制为 1200）。
- 不要上 FSRS-5 本地拟合，也不要让高稳定度词跳过拆解/猜义/拼写。`docs/版本规划.md` 写明暂无真实留存数据；四阶段训练是产品差异，不是该拆掉的负担。

另外两处要纠正，避免按错的前提开工：

1. **备份导入已经会合并**，不是从零开始的能力。同条用户词按较新的 `updatedAt`，同条 SRS 按较新的 `lastReview`。以后若要增强，是改进现有导入，而不是另做一套同步协议。
2. **仓库约定仍是 `dist/` 就是源码，没有构建步骤。** 这台电脑也没装 Node。工作区里已有未提交的 `tools/run-js-tests.py`、`tools/tests/core-smoke.js`，以及 `verify.sh` / `smoke-static-check.sh` 对 macOS JSC 的兜底，不要重做，更不要先搭 `src/` + 打包器 + Playwright。模块化源码和端到端冒烟以后可以再议，但会改发布契约，不是现在这一步。

真正该做的只有两步，先小后大：**Play D（音频 `epoch` / `rev`）→ Play E（按质量门槛补词根覆盖）**。词根才是当前短板：74 条词根，只覆盖 **119** 个词。

---

## 1. 已完成（勿重做）

| 项 | 说明 |
|---|---|
| JS 核心逻辑测试套件 | `tools/run-js-tests.py` + `tools/tests/core-smoke.js`（7 组测试，覆盖启动/词库/评分/FSRS/词缀/备份/导入）|
| 无 Node 环境兼容 | `tools/smoke-static-check.sh` 语法检查回退 macOS JSC；`tools/verify.sh` 已接入 JS 单测 |

这三项目前都还在工作区、未提交，接着用即可。

---

## 踩坑短列表（执行前先读）

1. **这台机器没装 Node**：测试和语法检查已改用 macOS 原生 Safari JSC 兜底，直接跑 `bash tools/verify.sh` 即可。
2. **`verify.sh` 的「本地服务」项**：在沙箱环境里会 FAIL（端口绑定被拦），在正常终端里是 PASS。不要因为这一项失败就以为别的也坏了。
3. **改 `dist/app.js` 后**：必须同时跑 `python3 tools/run-js-tests.py` 验证核心逻辑没被改坏。如果改了 FSRS / `pruneAudioCaches` / `buildChoices` / `gradeEnglish` / `splitAffixes` / `parseBackup` / 敏感词逻辑中的任何一处，对应的测试应当一起更新。
4. **扩展包音频**：改分片必须与 `dist/audio/index.json` 的版本字段**同批**发布；只升壳 CACHE 不够。D 落地后，追加新词跟 `rev`，只有重建旧分片才升 `epoch`（并触发清理）。
5. **词根数据 `roots.json`**：前端通过 `content/manifest.json` 的版本号决定是否拉新版；改了词根数据后需要同时递增 `manifest.json` 里 `roots.version`，并重新生成 `dist/roots-data.js`（内置兜底副本）。前端读的是 `rootData.words`，**不是** `decompositions`。

---

## Play D · 修复音频缓存「连坐清空」

### D.1 问题

每次用 `tools/merge-audio-packs.py` 追加新词音频时，`index.json` 的 `v` 会 +1（当前只有 `v: 2`，没有 `epoch` / `rev`）。前端 `loadAudioIndex()`（[dist/app.js:519–536](file:///Users/nan/Documents/word-desk/dist/app.js#L519-L536)）拿到新 `v` 后调用 `pruneAudioCaches(keep)`（[dist/app.js:428–435](file:///Users/nan/Documents/word-desk/dist/app.js#L428-L435)），会**删掉旧版本名下所有词缓存**。

实际效果：只是往末尾加了若干扩展词录音，用户手机上已经离线存好的旧词录音全部被清掉，下次播放要重新逐词下载。

### D.2 根因

缓存名只有一层：`wtp-audio-v{N}`。版本号 `v` 承担了两个互斥的职责：

- **A. 偏移安全**：旧分片被重建（字节偏移变了），旧缓存里的裸片段按旧偏移切出来是乱码，必须清掉。
- **B. 新词追加**：只在末尾加新 `pack-*.bin`，旧分片一个字节没动，旧缓存完全有效。

现在 A 和 B 共享同一个 `v`，导致 B（追加）也触发了 A（全清）的逻辑。

### D.3 方案

把 `v` 拆成两个字段：

```json
{
  "epoch": 2,
  "rev": 5,
  "packs": [...],
  "words": {...}
}
```

- **`epoch`**：只在全量重建（`build-audio-bundles.py`）时递增。旧分片字节偏移变了 → 旧缓存必须清。
- **`rev`**：每次追加（`merge-audio-packs.py`）递增。旧分片没动 → 旧缓存保留。

前端缓存名改跟 `epoch`：

```
wtp-audio-v{epoch}
```

旧 `index.json` 只有 `v`、没有 `epoch` 时，前端和脚本都回退读 `v`，行为与改前一致。

### D.4 要改的文件（共 4 处，外加 deploy.sh）

#### D.4.1 `dist/app.js`（3 处）

**处 1**：`audioCacheName` 函数（约第 408 行）

```js
// 改前
function audioCacheName(v) { return AUDIO_CACHE_PREFIX + (Number(v) || 1); }

// 改后
function audioCacheName(epoch) { return AUDIO_CACHE_PREFIX + (Number(epoch) || 1); }
```

**处 2**：`loadAudioIndex` 函数（约第 519–536 行）

```js
// 改前（第 529 行）
const name = audioCacheName(d.v);

// 改后：缓存名跟 epoch（全量重建版本），不跟 rev（追加版本）
const name = audioCacheName(d.epoch != null ? d.epoch : d.v);
```

**处 3**：`audioCacheWrite` 函数（约第 574 行，`loadAudioUrl` 内部调用）

```js
// 改前
audioCacheWrite(audioCacheName(idx.v), key, buf);

// 改后
audioCacheWrite(audioCacheName(idx.epoch != null ? idx.epoch : idx.v), key, buf);
```

#### D.4.2 `tools/merge-audio-packs.py`（1 处）

```python
# 改前（约第 100 行）
new_index["v"] = old_v + 1

# 改后：追加只递增 rev，不动 epoch（旧分片没变，旧缓存仍有效）
old_epoch = int(index.get("epoch") or index.get("v") or 0)
old_rev = int(index.get("rev") or index.get("v") or 0)
new_index["epoch"] = old_epoch      # 不变
new_index["rev"] = old_rev + 1      # +1
if "v" in new_index:
    del new_index["v"]              # 迁移完成后不再写 v
```

#### D.4.3 `tools/build-audio-bundles.py`（1 处，与上同理）

```python
# 改前（约第 95 行）
new_v = int((old_index or {}).get("v") or 0) + 1
index = {"v": new_v, "packs": packs, "words": words}

# 改后：全量重建，epoch 和 rev 都递增
old_epoch = int((old_index or {}).get("epoch") or (old_index or {}).get("v") or 0)
old_rev = int((old_index or {}).get("rev") or (old_index or {}).get("v") or 0)
index = {"epoch": old_epoch + 1, "rev": old_rev + 1, "packs": packs, "words": words}
```

### D.5 deploy.sh 适配

[deploy.sh](file:///Users/nan/Documents/word-desk/deploy.sh) 里读 `index.json` 版本号的地方（约第 61、68、115–123 行）需要从读 `v` 改为读 `epoch`，同时保留对 `v` 的兼容（旧版 `index.json` 只有 `v`）。

```python
# deploy.sh 里的 python3 单行改为：
python3 -c 'import json,sys; d=json.load(sys.stdin); print(int(d.get("epoch") or d.get("v") or 0))'
```

### D.6 验收

- [ ] `merge-audio-packs.py --dry-run` 输出 `epoch` 不变、`rev` +1
- [ ] 全量 `build-audio-bundles.py` 输出 `epoch` +1、`rev` +1
- [ ] 本地打开页面，播放一个词使其缓存 → 手动递增 `rev`（模拟追加）→ 刷新 → 再点同一个词 → **不重新下载**（DevTools Network 面板无请求）
- [ ] 手动递增 `epoch`（模拟全量重建）→ 刷新 → 旧缓存被清掉 → 点词时重新下载
- [ ] `DRY_RUN=1 bash deploy.sh` 通过
- [ ] `python3 tools/run-js-tests.py` 全绿（若测试里有 `audioCacheName` 相关断言，一并更新）
- [ ] 改完按 `AGENTS.md` 递增 `wtp-shell-vNN`

### D.7 明确不做

- 不改 MP3 编码格式（已是 4.61 KB/词，够小；换 Opus 会废掉 iOS Safari 的 `decodeAudioData`）
- 不按考试层拆音频包（各层词表高度重叠，分装会让同一个词的字节存 3–4 份）
- 不改分片文件名规则（`pack-NN.bin` 保持现状）
- 暂不把 `index.json` 再拆成 `idx-a.json` … `idx-z.json`；等索引本身成为瓶颈再做

---

## Play E · 词根构词图谱扩容

### E.1 现状

| 指标 | 当前值 |
|---|---|
| 词根条目 | 74 个（`meta.rootsInCorpus`） |
| 有词根拆解的词 | **119** 个（`meta.wordsWithRoot`，数据在 `words` 字段） |
| 有前缀/后缀标注的内置词 | 842 / 3400 |
| 同族词 ≥ 4 的词根 | 仅 4 个（`ag`、`form`、`cycl`、`struct`） |
| `overall` 整体记忆名单 | 8 个：`important` / `university` / `interest` / `understand` / `insect` / `people` / `water` / `automatic` |

产品核心是「按词缀/词根拆解再练」，但词根数据只覆盖约 3.5% 的内置词，词根专项训练几乎不可用。不要再堆考试包和泛化背词功能来补这个缺口。

### E.2 目标

把**内置 3400 词中可透明拆解的词**（词根义→现代义可推导）的词根覆盖，从 119 个提升到 **800+ 个**。

不追求覆盖全部 3400 词——日耳曼语单语素词（water、people）和语义固化词（understand、insect）不该强拆。

### E.3 方案

新增 `tools/build-roots.py`，输入内置词表 + 词根规则库，输出 `dist/content/roots.json`。**输出 schema 必须与现有文件一致**，前端才能继续用现有 `rootEntry()` / `rootRowsHTML()`，本步不改练习 UI。

#### E.3.1 数据来源

- **现有 74 个词根**（`dist/content/roots.json`）作为种子
- **842 个已标注前后缀的内置词**（`dist/words.js` + `dist/words-core.js` 的 `prefixes` / `suffixes` 字段）作为验证基准
- **外部词源参考**：可用公开词根词源表辅助标注，但最终数据必须经过规则校验；拿不准的进 `overall`，不要硬拆

#### E.3.2 质量硬约束（脚本必须拦）

1. **拼合还原**：`prefix_core + root_text + suffix_core` 拼回去必须等于（或合理包含于）原词拼写。拼不回去的 → 不入库
2. **词义透明度**：词根义 + 词缀义能推出现代义的才算可拆。已在 `overall` 名单里的词 → 不写入 `words`
3. **同族词最少 2 个**：孤立词根（同族词只有 1 个）价值太低 → 不入库
4. **置信度**：每条拆解带 `confidence`（0–1），低于 0.75 的只展示拆解、不进入「猜义」提问（前端已有此逻辑，见 [dist/app.js:161–170](file:///Users/nan/Documents/word-desk/dist/app.js#L161-L170) 与 `ROOT_CONF_MIN`）

#### E.3.3 执行步骤

1. 从 `dist/words.js` + `dist/words-core.js` 解析全部 3400 词，提取已有的 `prefixes` / `suffixes` 标注
2. 用规则匹配（常见拉丁/希腊词根 + 拼写变体表）+ 可选辅助标注，对 842 个有前后缀标注的词尝试识别词根
3. 对每条拆解跑 E.3.2 的四项硬约束
4. 人工抽检 ≥ 50 条
5. 生成 `dist/content/roots.json`，**顶层字段仍是 `version` / `meta` / `roots` / `words` / `overall`**，不要改成 `decompositions`
6. 同步重新生成 `dist/roots-data.js`（内置兜底副本）
7. 递增 `dist/content/manifest.json` 里的 `roots.version` 和 `roots.count`

#### E.3.4 `roots.json` 格式（钉死，与现有一致）

当前文件版本 `2026.11.03.3`。词条拆解在 **`words`**，不在 `decompositions`。`dist/app.js` 的 `rootEntry()` 读的是 `rootData.words[key]`。示例（取自现有 `recycle`）：

```json
{
  "version": "2026.xx.xx.1",
  "meta": {
    "rootsInCorpus": 150,
    "wordsWithRoot": 800,
    "note": "词根释义为教学义"
  },
  "roots": {
    "cycl": {
      "id": "cycl",
      "form": "cycl",
      "variants": ["cycl", "cycle"],
      "zh": "圆；轮",
      "en": "circle, wheel",
      "tier": 1,
      "origin": "Greek",
      "family": ["cycle", "recycle", "bicycle"],
      "homograph": ""
    }
  },
  "words": {
    "recycle": {
      "segments": [
        { "text": "re", "type": "prefix", "gloss_zh": "再次；重新" },
        { "text": "cycle", "type": "root", "gloss_zh": "圆；轮", "root": "cycl", "meaning_en": "circle, wheel" }
      ],
      "rootId": "cycl",
      "rootText": "cycle",
      "rootZh": "圆；轮",
      "confidence": 0.9,
      "segmentable": true,
      "decompType": "pedagogical",
      "note": ""
    }
  },
  "overall": {
    "important": "im+port+ant 词源成立，但现代义「重要」与「搬入」无关，语义不透明，按整体记忆"
  }
}
```

### E.4 验收

- [ ] `roots.json` 合法 JSON；所有 key 均为小写词形；顶层仍是 `roots` / `words` / `overall`
- [ ] 词根条目 ≥ 120（从 74 起步）
- [ ] 有词根拆解的词 ≥ 400（从 119 起步；冲 800+ 是目标，本步先过 400 且质量过关）
- [ ] 同族词 ≥ 4 的词根 ≥ 20（从 4 起步）
- [ ] 抽检 50 条拆解：拼合还原正确、词义透明、置信度合理
- [ ] `overall` 名单的词**没有**出现在 `words` 里
- [ ] `roots-data.js` 已同步重新生成
- [ ] `manifest.json` 的 `roots.version` 和 `roots.count` 已递增
- [ ] `python3 tools/run-js-tests.py` 全绿
- [ ] CACHE 已递增

### E.5 明确不做

- 不改前端练习 UI（词根专项入口已有实现，只是数据太少；数据补齐后自然激活）
- 不改 schema 字段名（尤其不要把 `words` 改成 `decompositions`）
- 不往 `overall` 名单里硬塞半透明词——宁可少收一个，不要用户质疑「为什么这样拆」
- 不碰扩展词包（6 个考试层的 14,000+ 词暂不做词根标注；先把核心 3400 词里能透明拆的做好）

---

## 建议执行顺序

**D（音频缓存）→ E（词根扩容）**

D 改动小（4 个文件加 `deploy.sh`，大约二十行）、风险可控、验证手段明确。E 是数据工程，工作量更大，但不改运行时架构。

### 本轮明确不做（以后再说）

- 拆 `src/`、加 esbuild / 单步打包、改「`dist/` 就是源码」的约定
- 用 Playwright 把冒烟清单自动化（16 条里大量「未验」是真的，但本机没 Node，也不是当前最高杠杆）
- WebRTC 对等同步、WebDAV / Gist、事件溯源
- 另起一套 LWW 同步协议（现有备份导入已经按较新记录合并）
- FSRS-5 本地拟合，或高稳定度词跳过四阶段
- 转 Opus、按考试包拆音频

---

## 给执行者的最低回报模板

1. 改了哪些路径
2. CACHE 从几升到几；音频若动了，`epoch` / `rev` 分别是几
3. 怎么验、哪几条没验
4. `python3 tools/run-js-tests.py` 的输出（贴 PASS/FAIL 汇总行）
5. `bash tools/smoke-static-check.sh` 的输出（贴合计行）
6. `git status`（确认未提交，除非负责人已下令）
