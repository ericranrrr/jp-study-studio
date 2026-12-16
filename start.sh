#!/bin/zsh
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PORT:-8787}"
echo "正在启动 日语精练台 (http://127.0.0.1:${PORT}) ..."
(sleep 1 && open "http://127.0.0.1:${PORT}") &
exec python3 "${DIR}/backend/server.py"
