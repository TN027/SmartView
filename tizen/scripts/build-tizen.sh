#!/usr/bin/env bash
set -euo pipefail

# SmartView — Samsung Tizen packaging script.
# Usage: bash tizen/scripts/build-tizen.sh [dist/apps/web] [dist/tizen]
#
# Produces:
#   - dist/tizen/www/                  (validated Tizen web widget contents)
#   - dist/tizen/SmartView.wgt         (if tizen CLI + signing profile configured)
#   - dist/tizen/SmartView-unsigned.wgt (unsigned package archive when certs absent)
#   - dist/tizen/SIGNING-REQUIRED.txt  (exact signing notice when certs absent)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
WEB_DIST="${1:-$REPO_ROOT/dist/apps/web}"
OUT_DIR="${2:-$REPO_ROOT/dist/tizen}"
STAGE_DIR="$OUT_DIR/www"

if [ ! -f "$WEB_DIST/index.html" ]; then
  echo "ERROR: Built web app not found at $WEB_DIST/index.html" >&2
  exit 1
fi

TV_JS_SRC="$REPO_ROOT/tv-shell/android/app/src/main/assets/tvshell/tv.js"
ICON_SRC="$REPO_ROOT/apps/web/src/assets/icons/icon-tv-256.png"
CONFIG_SRC="$REPO_ROOT/tizen/config.xml"
RUNTIME_DIR="$REPO_ROOT/tizen/runtime"

for req in "$TV_JS_SRC" "$ICON_SRC" "$CONFIG_SRC"; do
  if [ ! -f "$req" ]; then
    echo "ERROR: Required Tizen asset missing: $req" >&2
    exit 1
  fi
done

echo "[SmartView Tizen] Staging widget contents in $STAGE_DIR"
rm -rf "$OUT_DIR"
mkdir -p "$STAGE_DIR/tizen"

cp -a "$WEB_DIST/." "$STAGE_DIR/"

# Service workers are unsupported / unwanted inside file:// Tizen widgets.
rm -f \
  "$STAGE_DIR/ngsw-worker.js" \
  "$STAGE_DIR/ngsw.json" \
  "$STAGE_DIR/safety-worker.js" \
  "$STAGE_DIR/worker-basic.min.js"

cp "$CONFIG_SRC" "$STAGE_DIR/config.xml"
cp "$ICON_SRC" "$STAGE_DIR/icon.png"
cp "$RUNTIME_DIR/"*.js "$STAGE_DIR/tizen/"
cp "$RUNTIME_DIR/"*.css "$STAGE_DIR/tizen/"
cp "$TV_JS_SRC" "$STAGE_DIR/tizen/tv.js"

echo "[SmartView Tizen] Rewriting index.html for Tizen widget runtime"
node -e '
const fs = require("node:fs");
const path = require("node:path");
const indexPath = path.join(process.argv[1], "index.html");
let html = fs.readFileSync(indexPath, "utf8");

// Ensure relative base href for file:// widget loading.
if (/<base\s+href="[^"]*"\s*\/?>/i.test(html)) {
  html = html.replace(/<base\s+href="[^"]*"\s*\/?>/i, "<base href=\"./\" />");
} else {
  html = html.replace(/<head([^>]*)>/i, "<head$1>\n        <base href=\"./\" />");
}

// Allow Samsung AVPlay <object type="application/avplayer"> under CSP.
html = html.replace(/object-src\s+[^;"]+/gi, "object-src \x27self\x27");

// Remove web manifest link (unused in .wgt widgets).
html = html.replace(/\s*<link\s+rel="manifest"[^>]*\/?>/gi, "");

// Prevent duplicate injection if re-run.
html = html.replace(/\s*<!-- smartview-tizen-start -->[\s\S]*?<!-- smartview-tizen-end -->/gi, "");

const injection = [
  "        <!-- smartview-tizen-start -->",
  "        <link rel=\"stylesheet\" href=\"tizen/tizen-avplay.css\" />",
  "        <script src=\"$WEBAPIS/webapis/webapis.js\"></script>",
  "        <script src=\"tizen/tizen-platform.js\"></script>",
  "        <script src=\"tizen/tizen-network-adapter.js\"></script>",
  "        <script src=\"tizen/tizen-avplay.js\"></script>",
  "        <script src=\"tizen/tizen-tvshell-adapter.js\"></script>",
  "        <script src=\"tizen/tizen-tv-bootstrap.js\"></script>",
  "        <script src=\"tizen/tv.js\"></script>",
  "        <!-- smartview-tizen-end -->",
].join("\n");

if (!/<\/head>/i.test(html)) {
  console.error("ERROR: </head> not found in index.html");
  process.exit(1);
}
html = html.replace(/<\/head>/i, injection + "\n    </head>");
fs.writeFileSync(indexPath, html, "utf8");
' "$STAGE_DIR"

echo "[SmartView Tizen] Validating config.xml and widget layout"
node -e '
const fs = require("node:fs");
const path = require("node:path");
const stage = process.argv[1];
const xml = fs.readFileSync(path.join(stage, "config.xml"), "utf8");
const requiredStrings = [
  "id=\"TN027SV001.SmartView\"",
  "package=\"TN027SV001\"",
  "<tizen:profile name=\"tv-samsung\"",
  "http://tizen.org/privilege/internet",
  "http://tizen.org/privilege/tv.inputdevice",
  "http://developer.samsung.com/privilege/avplay",
  "<name>SmartView</name>",
  "Developed by RaviPatidar",
];
for (const token of requiredStrings) {
  if (!xml.includes(token)) {
    console.error("ERROR: config.xml missing required entry:", token);
    process.exit(1);
  }
}
for (const rel of [
  "index.html",
  "config.xml",
  "icon.png",
  "tizen/tizen-platform.js",
  "tizen/tizen-network-adapter.js",
  "tizen/tizen-avplay.js",
  "tizen/tizen-avplay.css",
  "tizen/tizen-tvshell-adapter.js",
  "tizen/tizen-tv-bootstrap.js",
  "tizen/tv.js",
]) {
  if (!fs.existsSync(path.join(stage, rel))) {
    console.error("ERROR: Staged widget missing:", rel);
    process.exit(1);
  }
}
const indexHtml = fs.readFileSync(path.join(stage, "index.html"), "utf8");
if (!indexHtml.includes("object-src \x27self\x27")) {
  console.error("ERROR: index.html CSP does not allow object-src \x27self\x27 for AVPlay");
  process.exit(1);
}
if (!indexHtml.includes("<base href=\"./\" />")) {
  console.error("ERROR: index.html does not use relative <base href=\"./\" />");
  process.exit(1);
}
console.log("[SmartView Tizen] Manifest and staged assets validated.");
' "$STAGE_DIR"

# Also validate XML well-formedness if python3 is available.
if command -v python3 >/dev/null 2>&1; then
  python3 -c '
import sys, xml.etree.ElementTree as ET
ET.parse(sys.argv[1])
print("[SmartView Tizen] config.xml is well-formed XML.")
' "$STAGE_DIR/config.xml"
fi

SIGNED=false
PROFILE_NAME="${TIZEN_SECURITY_PROFILE:-}"

if command -v tizen >/dev/null 2>&1 && [ -n "$PROFILE_NAME" ]; then
  echo "[SmartView Tizen] Packaging and signing SmartView.wgt with profile: $PROFILE_NAME"
  tizen package -t wgt -s "$PROFILE_NAME" -o "$OUT_DIR" -- "$STAGE_DIR"
  BUILT_WGT="$(find "$OUT_DIR" -maxdepth 1 -name '*.wgt' | head -n 1 || true)"
  if [ -n "$BUILT_WGT" ] && [ -f "$BUILT_WGT" ]; then
    if [ "$BUILT_WGT" != "$OUT_DIR/SmartView.wgt" ]; then
      mv "$BUILT_WGT" "$OUT_DIR/SmartView.wgt"
    fi
    SIGNED=true
    echo "[SmartView Tizen] Signed package ready: $OUT_DIR/SmartView.wgt"
  fi
fi

if [ "$SIGNED" != "true" ]; then
  echo "[SmartView Tizen] Samsung signing certificates / Tizen CLI profile not configured."
  echo "[SmartView Tizen] Creating UNSIGNED widget archive: $OUT_DIR/SmartView-unsigned.wgt"
  if command -v python3 >/dev/null 2>&1; then
    python3 -c '
import os, sys, zipfile
stage, out_wgt = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out_wgt, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(stage):
        dirs.sort()
        files.sort()
        for name in files:
            full = os.path.join(root, name)
            rel = os.path.relpath(full, stage).replace(os.sep, "/")
            zf.write(full, rel)
print("[SmartView Tizen] Wrote", out_wgt, os.path.getsize(out_wgt), "bytes")
' "$STAGE_DIR" "$OUT_DIR/SmartView-unsigned.wgt"
  else
    (cd "$STAGE_DIR" && zip -r -q "$OUT_DIR/SmartView-unsigned.wgt" .)
  fi

  cat > "$OUT_DIR/SIGNING-REQUIRED.txt" <<'EOF'
SmartView Samsung Tizen — Signing Required
==========================================

This build produced an UNSIGNED widget archive:
  SmartView-unsigned.wgt

Retail Samsung Smart TVs WILL NOT install an unsigned .wgt package.
To produce an installable signed SmartView.wgt:

1. Install Tizen Studio + TV Extensions + Samsung Certificate Extension.
2. Create a Samsung Author certificate and a Samsung Distributor certificate
   containing your target TV's DUID (Developer Mode enabled on the TV).
3. Save the certificate profile in Tizen Studio Certificate Manager
   (for example: SmartViewProfile).
4. Re-sign the package from PowerShell:
   tizen package -t wgt -s SmartViewProfile -o . -- SmartView-unsigned.wgt
   Rename the output to SmartView.wgt.
5. Install on your TV:
   sdb connect <TV_IP>:26101
   tizen install -n SmartView.wgt -t <TV_DEVICE_ID>

See SMARTVIEW-TIZEN-REPORT.md for complete step-by-step instructions.
No private certificates, passwords, or DUIDs are committed to this repository.
EOF
fi
