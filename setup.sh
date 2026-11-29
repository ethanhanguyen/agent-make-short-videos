#!/usr/bin/env bash
# One-time setup: engine + web UI dependencies + seeded config.
set -euo pipefail
cd "$(dirname "$0")"

echo "==> Checking prerequisites"
for cmd in git uv node python3; do
  command -v "$cmd" >/dev/null || { echo "Missing: $cmd — install it first"; exit 1; }
done

# pnpm: use corepack (ships with Node) or npm as fallback
if ! command -v pnpm >/dev/null 2>&1; then
  echo "==> pnpm not found — enabling via corepack/npm"
  if command -v corepack >/dev/null 2>&1; then
    corepack enable 2>/dev/null || true
    corepack prepare pnpm@latest --activate 2>/dev/null || true
  fi
  command -v pnpm >/dev/null 2>&1 || npm install -g pnpm
  command -v pnpm >/dev/null 2>&1 || { echo "Could not install pnpm — install it manually: npm i -g pnpm"; exit 1; }
fi

# ffmpeg: soft requirement (the engine can auto-download it)
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "⚠ ffmpeg not found — the engine will try to auto-download it."
  echo "  To install it yourself: brew install ffmpeg (macOS) or your distro's package manager."
fi

PINNED_TAG="v1.3.11"

if [ ! -d engine ]; then
  echo "==> Cloning MoneyPrinterTurbo at pinned tag ${PINNED_TAG}"
  git clone --depth 1 --branch "${PINNED_TAG}" \
    https://github.com/harry0703/MoneyPrinterTurbo.git engine
fi

echo "==> Installing engine dependencies (uv)"
(cd engine && uv sync --frozen)

# Pick a free engine port (8080 is often taken by other dev servers).
ENGINE_PORT=${ENGINE_PORT:-8081}
while lsof -nP -iTCP:$ENGINE_PORT -sTCP:LISTEN >/dev/null 2>&1; do
  ENGINE_PORT=$((ENGINE_PORT + 1))
done

echo "==> Seeding engine/config.toml"
cd engine
if [ ! -f config.toml ]; then
  cp config.example.toml config.toml
  # Quality defaults (see README "Quality presets"): narrative material
  # ordering, hardware codec on macOS, engine on a free port.
  python3 - <<PYEOF
import re, sys
s = open("config.toml").read()
if "match_materials_to_script = " in s:
    s = s.replace("match_materials_to_script = false", "match_materials_to_script = true", 1)
codec = "h264_videotoolbox" if sys.platform == "darwin" else "libx264"
if not re.search(r"^video_codec\s*=", s, re.M):
    # v1.3.11 reads via config.app.get(...) — the key must live in [app]
    s = s.replace("[app]\n", f'[app]\nvideo_codec = "{codec}"\n', 1)
s = re.sub(r"^listen_port = .*$", f"listen_port = ${ENGINE_PORT}", s, count=1, flags=re.M)
open("config.toml", "w").write(s)
PYEOF
  echo "    created config.toml (engine on :${ENGINE_PORT}) — add API keys via the web UI Settings page"
else
  echo "    config.toml already exists — left untouched (expecting engine on :${ENGINE_PORT})"
fi
cd ..

echo "==> Installing web dependencies (pnpm)"
cd web
if [ ! -f .env.local ]; then
  cat > .env.local <<EOF
MPT_API_URL=http://127.0.0.1:${ENGINE_PORT}
MPT_API_KEY=
ENGINE_DIR=../engine
EOF
fi
pnpm install
cd ..

echo
echo "✅ Setup complete. Next:"
echo "   1) ./dev.sh          (starts engine :${ENGINE_PORT} + web UI :3000)"
echo "   2) open http://localhost:3000/settings  (add LLM + Pixabay or Coverr key)"
echo "   3) open http://localhost:3000             (create videos)"
