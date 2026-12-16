#!/usr/bin/env sh
cd "$(dirname "$0")"
PORT=${PORT:-8765}
if command -v node >/dev/null; then
  [ -d node_modules/@anthropic-ai/sdk ] || npm ci --omit=dev --no-audit --no-fund --fetch-retries=1 --fetch-timeout=20000 || echo "Hinweis: Abhaengigkeiten nicht installiert (offline?). KI-Pruefung erst nach npm install."
  exec node tools/serve.mjs "$PORT"
fi
exec python3 -m http.server "$PORT" --bind 127.0.0.1
