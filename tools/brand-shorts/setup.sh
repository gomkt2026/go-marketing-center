#!/bin/bash
# 第一次用、或換電腦時跑一次
set -e
cd "$(dirname "$0")"
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "找不到 ffmpeg。Mac 請先執行：brew install ffmpeg"; exit 1
fi
PY=${PYTHON:-python3}
[ -d .venv ] || "$PY" -m venv .venv
source .venv/bin/activate
pip install -q --upgrade pip
pip install -q -r requirements.txt
python shorts.py doctor
echo
echo "完成。之後每次使用先執行：source .venv/bin/activate"
