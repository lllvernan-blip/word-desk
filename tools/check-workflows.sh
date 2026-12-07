#!/usr/bin/env bash
# 校验 .github/workflows/ 下每个 workflow 文件的 YAML 能不能解析。
#
# 为什么单独做这一道：workflow 文件写错不会让某一步失败，GitHub 在解析阶段
# 就把整份文件拒掉，run 显示 0 秒 failure 和 "This run likely failed because
# of a workflow file issue"。那一步 CI 救不了自己，只能在推之前本地验。
#
# 最常见的一种错：run: 后面跟一段含「冒号 + 空格」的命令，比如
#     run: git subtree 2>&1 | grep -q '^usage: git subtree'
# YAML 会把 `usage: ` 那个冒号当成键值分隔，整行解析不出来。给整行加引号即可。

set -euo pipefail
cd "$(dirname "$0")/.."

shopt -s nullglob
files=(.github/workflows/*.yml .github/workflows/*.yaml)
if [ ${#files[@]} -eq 0 ]; then
  echo "→ 没有 workflow 文件，跳过"
  exit 0
fi

command -v ruby >/dev/null 2>&1 \
  || { echo "✗ 找不到 ruby，无法校验 workflow 语法（macOS 和 ubuntu runner 都自带）" >&2; exit 1; }

bad=0
for f in "${files[@]}"; do
  if out=$(ruby -ryaml -e '
    begin
      YAML.load_file(ARGV[0])
    rescue StandardError => e
      puts e.message.lines.first.to_s.strip.sub(/\A\([^)]*\):\s*/, "")
      exit 1
    end
  ' "$f" 2>&1); then
    echo "✓ $f"
  else
    echo "✗ $f 解析失败：$out" >&2
    bad=1
  fi
done

if [ "$bad" -ne 0 ]; then
  echo >&2
  echo "推上去 GitHub 会在解析阶段整份拒掉，你只会收到一条 0 秒的失败通知。" >&2
  echo "先按上面的行列号改好再推。" >&2
  exit 1
fi

echo "✓ workflow 文件都能解析"
