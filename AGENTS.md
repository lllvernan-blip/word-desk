# 单词场景练习台（word-desk）

网页版提供词缀拆解背词，DSH 插件另提供场景对话练习。网页版为纯静态 PWA，无构建步骤：`dist/` 里的文件就是全部源码，改完即生效。

- 线上地址：https://lllvernan-blip.github.io/word-desk/
- 托管：GitHub Pages，站点源分支为 `gh-pages`（内容等于 `dist/`），远端 `origin`
- 部署只走一个入口：`bash deploy.sh`（先提交、后发布；只校验 + 推送，不改文件）
- 当前目录是独立轻量版，原项目及上一版目录不动

## AI Coding 标准工作流（SDD 规范驱动 + AI-DLC 人工审批 + 可选 TDD）

1. **确认需求**。收到目标后，先静默只读 README、项目规则和相关源码，归纳目标、范围与验收标准，主动追问缺失或有歧义的内容。等用户确认后再推进。
2. **先审文档**。新功能或大改动先在仓库的 `docs/` 下创建或更新 `PRD.md`（需求与验收标准）、`ARCHITECTURE.md`（技术方案与架构合写）、`ROADMAP.md`（阶段、交付物与验收条件）。用户批准三份文档后才能编码。小修补可在任务中简记改法和验证方式，按一个阶段处理。
3. **按规范实现**。遵守本仓 AGENTS、RULES 中的编码、Git、测试质量和安全约定，以及下文的同步要求。核心业务逻辑默认采用 TDD，先写测试并确认按预期失败，再实现、跑通并重构。UI 和探索性原型可灵活安排测试顺序，仍须验证。
4. **逐阶段验收**。按路线图推进，每阶段列出已完成功能、测试结果、可体验的成果与操作步骤、风险和下一步。等待用户明确验收通过，才能进入下一阶段。
5. **最终交付**。核对文档与实现一致，提供可复跑的验证命令、实际结果和测试报告，列明失败项、未验证项及原因。

**变更管理**贯穿全程。已确认范围内的日常实现细节由 AI 自主决定。发现需求不合理、方案不可行或范围扩大时，立即暂停相关工作，说明原因、影响和备选方案，更新相关文档并标明待确认的变更，等用户确认后再继续。

## 文件结构（都在 dist/ 下）

| 文件 | 作用 |
|---|---|
| `index.html` / `styles.css` / `app.js` | 主应用界面与逻辑（两端唯一维护源；在此仓执行 `node tools/sync-plugin.mjs --write --plugin-root <插件仓路径>` 更新插件镜像） |
| `env.js` | 站点平台适配层（`audio/` 分片 Range 播放、6 层扩展词包、设置面板注入） |
| `words.js` / `words-core.js` | 词库数据（`words-core.js` 由脚本生成，**勿手改**） |
| `roots-data.js` | 词根数据离线兜底（脚本生成，**勿手改**） |
| `content/` | 词库与词根的可热更新 JSON（manifest.json / roots.json / words-extra.json） |
| `content/pronunciation/` | 4 条分义项录音与来源清单 sources.json，随镜像一起同步到插件 |
| `audio/` | 发音包：`pack-slim-000.bin`～`pack-slim-071.bin` 共 72 个分片 + `index.json` 索引，音频约 27.85 MiB。前端按词查索引、用 HTTP Range 只取该词那几 KB，支持 Range 时不下载整包；**播过的词会按词存进 Cache Storage（`wtp-audio-v{index.epoch}`），断网重载后仍可播放** |
| `sw.js` | Service Worker，当前缓存版本 `wtp-shell-v78` |
| `manifest.webmanifest` / `icons/` | PWA 清单与图标 |
| `../tools/build-audio-bundles.py` | 把零散 mp3 打成 `audio/` 分片 + 索引（仓库根目录，不属于站点资源） |

## 数据与路径约定

- 词条主键一律用小写词形（`lower`）：`userWords` 的 `lower`、`srs` 的 `word` 都是小写，自建词/内置词/远端词库同口径，不要新引入保留原样大小写的主键。
- 备份只含学习进度（设置、复习记录、错题本、每日统计、自建词条），**不含**扩展词包内容与短期埋点事件；`BACKUP_SCHEMA` 与库名 `wtp.db.v3` 一并钉死，不要改。
- 站点路径固定 `/word-desk/`：仓库名不改、不改成根路径部署，`manifest.webmanifest`、`sw.js` 的 CORE 与全站相对路径都按这个前缀。

## 发音包构建流程

轻量版不提交散装音频。用上层 `node audio-slim.mjs --check ../单词练习台-精简审查` 比对全量覆盖（在上层目录执行）。以下旧构建流程只用于准备独立源目录或换声库，不要在已打包的轻量版目录直接跑，否则旧的全量步骤可能覆盖扩展词发音：

1. `python3 tools/build-audio-pronunciation.py --from-dist dist --out _archive/output-20261105/pronunciation-ab/audio-ljspeech --voice ljspeech-medium`（`--out` 只是本地中间产物目录，已被 `.gitignore` 覆盖，不必入库）
2. 把生成的 mp3 复制进 `dist/audio/`
3. `python3 tools/build-audio-bundles.py`（默认每 200 词一片，自动删掉散装 mp3）

> 注意：全量重建只读取内置词表，会把扩展词音频从索引中移除；扩展词音频请用 `tools/merge-audio-packs.py` 追加，不要直接全量重建。

为什么不分 3400 个文件：文件数太多时静态托管同步慢、容易发布失败。分片后前端用 Range 取单词字节，首次播放仍是一个几 KB 的请求。站点若不支持 Range（本地 `python3 -m http.server` 就是），前端会自动退回「下载整包再切片」，结果一致但慢，只用于本地调试。

## 修改规则

1. 站点静态源码只在本目录的 `dist/` 里改，不要新建平行副本
2. 改了任何静态资源（html/css/js/json）后，必须把 `sw.js` 里的 `CACHE = 'wtp-shell-vNN'` 版本号递增（当前 v78），否则用户端会一直拿旧缓存；`audio/` 的分片走 Range 请求、不经 Service Worker 缓存。音频包版本拆成 `epoch` 和 `rev` 两个字段：**换声库或缓存格式升 `epoch`（旧缓存作废）；同音源、同词键的重新分片或追加只升 `rev`（已播放的 MP3 继续可用），改变内容的分片必须改文件名**。`audio/` 内容变了而 `epoch` 和 `rev` 都没动，`deploy.sh` 会拦下发布；老客户端读不到 `epoch` 时回退读 `v`，照样能播
3. 改完先本地验证：`bash tools/verify.sh`（静态冒烟、JS 单测、版本一致性、对比度、本地起服务）；再做手工冒烟就 `python3 -m http.server 8000 --directory dist`，浏览器打开 http://localhost:8000 检查主流程
4. 验收通过且需要发布时：`git add <具体路径>`（不要 `git add -A`）→ `git commit -m "上线：..."` → `bash deploy.sh`；脚本只校验并推送，不做提交。只想自检用 `DRY_RUN=1 bash deploy.sh`
5. 发布前确认没有其他 agent 正在同时改这个目录，且工作区已提交干净（deploy.sh 会拦截脏工作区）
6. 改 `.github/workflows/` 下任何文件后，提交前先跑 `bash tools/check-workflows.sh`。workflow 语法错不会让某一步失败，GitHub 在解析阶段就整份拒掉，run 显示 0 秒 failure 和 “This run likely failed because of a workflow file issue”，CI 自己救不了自己，只能靠推之前本地验。最常见的踩法是 `run:` 后面那段命令里带了「冒号+空格」（例如 `grep -q '^usage: git subtree'`），YAML 会把那个冒号当成键值分隔，给整行加引号即可

## 仓库内容边界

只提交项目文件本身；过程文件与 AI 工具沉淀留在本地。判据一句话：**换台机器、换个人接手，这文件还是项目的一部分吗？** 不是就别进仓库。

**该进**：`dist/`（发布源）、`docs/`、`tools/`、`deploy.sh`、`README.md`、`AGENTS.md`、`NOTICE.md`、`.gitignore`。

**不该进**：`.workbuddy/`、`.trae/`、`.qoder*` 及其他 IDE/助手的工作记忆与配置、`_archive/`（review 快照、导出的 docx/html、实验页面）、`_vendor/`、临时脚本、日志、`.DS_Store`、本地数据。

**操作**：
1. 提交前先看 `git status`；
2. 用 `git add <具体路径>`，**不要用 `git add -A`**（它会把工作区里冒出来的过程文件一起带上）；
3. 发现已跟踪的无关文件：`git rm --cached <路径>`（本地文件保留），再确认 `.gitignore` 有对应规则。

**坑**：`.gitignore` 只对**未跟踪**文件生效。文件一旦进过索引，后补的规则对它无效；而 `git check-ignore` 对被跟踪文件返回空，看起来像"规则已经生效"，实际没有——必须先 `git rm --cached`，`check-ignore` 才会命中。

**风险**：本仓库是 public。误提交的内容会留在历史 commit 里，取消跟踪只保证"以后不再带"，抹不掉历史（彻底清除要重写全部 commit hash 并 force push）。


发音与复习开发副本：录音目录 `dist/content/pronunciation/` 同步到插件，其来源和授权见 `sources.json`。录音变更用新版本文件名、同步两个 Service Worker 的离线列表，再用本仓的 `tools/sync-plugin.mjs`，显式给出插件仓路径；用 `node --test tools/tests/mirror-sync.mjs` 校验同步安全。普通发音包和旧进度格式不跟着变。
