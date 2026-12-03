#!/usr/bin/env bash
# Runs once when the Codespace is created: installs Ollama, downloads a local model, writes .env.
set -e
cd "$(dirname "$0")/.."
MODEL="${EGENT_LOCAL_MODEL:-qwen3:4b}"

if ! command -v ollama >/dev/null; then
  echo "▶ Installing Ollama…"
  command -v zstd >/dev/null || { sudo apt-get update -qq && sudo apt-get install -y -qq zstd >/dev/null; }
  curl -fsSL https://ollama.com/install.sh | sh
fi

pgrep -x ollama >/dev/null || (setsid nohup ollama serve >/tmp/ollama.log 2>&1 &)
for i in $(seq 1 30); do curl -s localhost:11434/api/version >/dev/null && break; sleep 1; done

echo "▶ Downloading model $MODEL (a few GB, takes a few minutes)…"
ollama pull "$MODEL"

if [ ! -f .env ]; then
  cp .env.example .env
  sed -i "s|^PROVIDER=.*|PROVIDER=openai|; s|^MODEL=.*|MODEL=$MODEL|; s|^API_KEY=.*|API_KEY=ollama|; s|^BASE_URL=.*|BASE_URL=http://localhost:11434/v1|; s|^MAX_TOKENS=.*|MAX_TOKENS=4096|" .env
  echo "CONTEXT_LIMIT=30000" >> .env
fi
echo "✓ Egent is ready. Panel: the 'Egent panel' tab in PORTS (port 3737)."
