#!/usr/bin/env bash
# Runs every time the Codespace starts: starts Ollama and the Egent panel in the background.
cd "$(dirname "$0")/.."
pgrep -x ollama >/dev/null || (setsid nohup ollama serve >/tmp/ollama.log 2>&1 &)
for i in $(seq 1 30); do curl -s localhost:11434/api/version >/dev/null && break; sleep 1; done
pkill -f "bin/egent.js web" 2>/dev/null
setsid nohup node bin/egent.js web --no-open >/tmp/egent.log 2>&1 &
sleep 1; echo "✓ Egent panel on port 3737 (logs: /tmp/egent.log)"
