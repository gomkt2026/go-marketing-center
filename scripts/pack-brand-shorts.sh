#!/bin/bash
# 把通用剪輯 Skill 打包成後台下載的 zip。改了 tools/brand-shorts 就要重跑。
set -e
cd "$(dirname "$0")/.."
OUT="$PWD/public/downloads/brand-shorts.zip"
mkdir -p public/downloads; rm -f "$OUT"
cd tools
zip -q -X "$OUT" brand-shorts/{SKILL.md,shorts.py,render.py,sfx.py,setup.sh,requirements.txt}
unzip -l "$OUT"
