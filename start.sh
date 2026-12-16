#!/usr/bin/env sh
cd "$(dirname "$0")"
PORT=${PORT:-8765}
if command -v node >/dev/null; then
  [ -d node_modules/@anthropic-ai/sdk ] || npm install --omit=dev --no-audit --no-fund || true
  exec node tools/serve.mjs "$PORT"
fi
exec python3 -m http.server "$PORT" --bind 127.0.0.1
