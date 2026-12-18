#!/usr/bin/env sh
# Minimal POSIX shell fallback probe (runs probe_env.py if Python is available,
# otherwise outputs basic shell environment facts to .harness/probe_result.txt).

set -eu

mkdir -p .harness

if command -v python3 >/dev/null 2>&1; then
  exec python3 tools/probe_env.py
elif command -v python >/dev/null 2>&1; then
  exec python tools/probe_env.py
fi

{
  echo "=== Gemini Sandbox Fallback Shell Probe ==="
  echo "Date   : $(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo unknown)"
  echo "Uname  : $(uname -a 2>/dev/null || echo unknown)"
  echo "Pwd    : $(pwd)"
  echo "Shell  : ${SHELL:-unknown}"
  echo -n "CLIs   :"
  for c in sh bash node npm git rg grep jq sed awk tar zip unzip sqlite3 pandoc ffmpeg; do
    if command -v "$c" >/dev/null 2>&1; then
      printf " %s" "$c"
    fi
  done
  echo ""
} | tee .harness/probe_result.txt
