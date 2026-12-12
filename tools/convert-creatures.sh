#!/usr/bin/env bash
# Convert all staged creature FBX packs to GLB (with animations) via headless Blender.
# Usage: tools/convert-creatures.sh [name ...]
#   No names: every staged FBX, no material pass.
#   Names: only those species (e.g. wolf cow), with the per-species material
#   config from tools/creature-materials.json applied.
# Output: tools/staging/creatures-glb/<name>.glb + report at tools/staging/creatures-glb/report.json
set -euo pipefail
cd "$(dirname "$0")/.."

BLENDER="${BLENDER:-$HOME/blender/blender-5.3.0-linux-x64/blender}"
STAGING=tools/staging
OUT=$STAGING/creatures-glb
mkdir -p "$OUT"

node - "$STAGING" "$OUT" "$@" <<'EOF'
const fs = require('fs'), path = require('path');
const [staging, out, ...names] = process.argv.slice(2);
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const want = new Set(names.map(norm));
const config = JSON.parse(fs.readFileSync('tools/creature-materials.json', 'utf8'));
const manifest = [];
const root = path.join(staging, 'creatures');
for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
  // FBX folders are nested: <pack>/<maybe-subdir>/FBX; flat files sit at the root.
  const files = dir.isDirectory() ? findFbx(path.join(root, dir.name)) : dir.name.endsWith('.fbx') ? [path.join(root, dir.name)] : [];
  for (const f of files) {
    const name = norm(path.basename(f, '.fbx'));
    if (want.size && !want.has(name)) continue;
    const entry = { src: f, dst: path.join(out, name + '.glb') };
    if (want.size) {
      const species = config.species?.[name] ?? {};
      entry.material = {
        texture: species.texture ?? config.texture,
        detail: species.detail ?? config.detail,
        tint: species.tint,
        shade: species.shade,
        colors: species.colors,
        basemap: species.basemap,
        tile: species.tile ?? config.tile,
        resolution: config.resolution,
      };
    }
    manifest.push(entry);
  }
}
function findFbx(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...findFbx(p));
    else if (e.name.endsWith('.fbx')) out.push(p);
  }
  return out.sort();
}
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 1));
console.log(`manifest: ${manifest.length} models`);
EOF

"$BLENDER" -b -P tools/convert-creatures.py -- "$OUT/manifest.json" > "$OUT/blender.log" 2>&1 || true
grep -E 'GRIT_CYCLES_DEVICE' "$OUT/blender.log" | sort -u || true
grep -E 'GRIT_CREATURE_REPORT' "$OUT/blender.log" | sed 's/^GRIT_CREATURE_REPORT //' > "$OUT/blender-report.json" || true
[ -s "$OUT/blender-report.json" ] || echo "no blender report"

node - "$OUT" <<'EOF'
const fs = require('fs'), path = require('path');
const out = process.argv[2];
const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
let blender = [];
try { blender = JSON.parse(fs.readFileSync(path.join(out, 'blender-report.json'), 'utf8')); } catch {}
const byName = new Map(blender.map((b) => [b.name, b]));
const report = manifest.map((m) => {
  const p = m.dst;
  const name = path.basename(p, '.glb');
  const b = byName.get(name) ?? {};
  return {
    name,
    ok: fs.existsSync(p) && fs.statSync(p).size > 1000,
    bytes: fs.existsSync(p) ? fs.statSync(p).size : 0,
    size: b.size, baseY: b.baseY, animations: b.animations, error: b.error,
  };
});
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
const bad = report.filter((r) => !r.ok);
console.log(`converted ${report.length - bad.length}/${report.length}` + (bad.length ? ` FAILED: ${bad.map((b) => b.name).join(', ')}` : ''));
EOF
