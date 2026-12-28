#!/bin/bash
# Builds the demo as a web page in web/dist. Serve that folder over HTTP.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
dist="$here/dist"
cd "$root"

if [[ -z "${BLOOD_WASM_LD:-}" ]] && ! command -v wasm-ld >/dev/null; then
    # Rust toolchains carry the same linker.
    for ld in "$HOME"/.rustup/toolchains/*/lib/rustlib/*/bin/gcc-ld/wasm-ld; do
        [[ -x "$ld" ]] && export BLOOD_WASM_LD="$ld"
    done
fi

mkdir -p "$dist"
blood pkg fetch
blood build demo --cdylib --target wasm32-unknown-unknown -o "$dist/surface.wasm"

# Folder of a locked package in Blood's package cache, which names folders by content hash.
package_dir() {
    local hash dir
    hash="$(grep -A6 "name: \"$1\"" package.lock | sed -n 's/.*hash: "blake3:\([0-9a-f]*\)".*/\1/p' | head -1)"
    for dir in "${BLOOD_PKG_CACHE:-}" "${BLOOD_CACHE_DIR:+$BLOOD_CACHE_DIR/v1/pkgs}" \
        "${XDG_CACHE_HOME:+$XDG_CACHE_HOME/blood/v1/pkgs}" "$HOME/.cache/blood/v1/pkgs" "/tmp/blood-cache-$(id -u)/v1/pkgs"; do
        if [[ -n "$dir" && -n "$hash" && -d "$dir/$hash" ]]; then
            echo "$dir/$hash"
            return
        fi
    done
    echo "web/build.sh: $1 is not in the package cache" >&2
    return 1
}

# Replaces one line's text, and stops if the pinned host no longer has it.
patch_line() {
    local file="$1" old="$2" new="$3"
    python3 - "$file" "$old" "$new" <<'PY'
import pathlib, sys
path, old, new = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
text = path.read_text()
if text.count(old) != 1:
    sys.exit(f"web/build.sh: expected exactly one {old!r} in {path.name}")
path.write_text(text.replace(old, new))
PY
}

js="$(package_dir ui.web)/js"
# `install` because the cache is read-only and `cp` would keep that.
install -m 644 "$js"/{abi,trap,host,window,render,editor}.js "$here"/{index.html,keys.js} "$root/LICENSE-BLOOD" "$dist/"
install -m 644 "$(package_dir ui)/linux/shaders.wgsl.inc" "$dist/ui.wgsl"

# Wasm has no clock, so the page passes in the local date as days since 1970.
patch_line "$dist/window.js" 'e.open_surface(width, height, reduced ? 1 : 0)' \
    'e.open_surface(width, height, reduced ? 1 : 0, localDay())'
cat >>"$dist/window.js" <<'JS'

function localDay() {
  const now = new Date()
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000
}
JS

# The stock host keeps arrow and paging keys from Blood. See keys.js.
patch_line "$dist/host.js" "    listen(window, 'keydown', e => {
      if (tornDown || ui.dead) return" "    listen(window, 'keydown', e => {
      if (tornDown || ui.dead) return
      if (forwardKey(e, inSurface, (mods, code) => send(ev.key, mods, code))) return"
patch_line "$dist/host.js" "import { bindEditor } from './editor.js'" "import { bindEditor } from './editor.js'
import { forwardKey } from './keys.js'"
echo "built $dist"
