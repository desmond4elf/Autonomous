#!/bin/bash
# Signs, notarizes and verifies the macOS release. Enabled by AUTONOMOUS_MAC_SIGNING in CI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENTITLEMENTS="$ROOT/installer/entitlements.mac.plist"
MODE="${AUTONOMOUS_MAC_SIGNING:-}"

fail() { echo "error: $*" >&2; exit 1; }
case "$MODE" in
  adhoc|developer-id) ;;
  *) fail "AUTONOMOUS_MAC_SIGNING must be adhoc or developer-id" ;;
esac
if [ "$MODE" = developer-id ]; then
  for name in APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID MAC_SIGNING_IDENTITY MAC_SIGNING_KEYCHAIN; do
    [ -n "${!name:-}" ] || fail "$name is missing"
  done
fi

WORK=""
MOUNTED=""
cleanup() {
  if [ -n "$MOUNTED" ]; then hdiutil detach "$MOUNTED" -quiet || hdiutil detach "$MOUNTED" -force -quiet || true; fi
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
}
trap cleanup EXIT
make_work() {
  if [ -z "$WORK" ]; then WORK="$(mktemp -d "${TMPDIR:-/tmp}/autonomous-sign.XXXXXX")"; fi
}

notarize() {
  local file="$1" result="$WORK/notary-$2.json" id="" rc=0
  echo "Submitting $(basename "$file") for notarization"
  xcrun notarytool submit "$file" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait --timeout 45m --output-format json > "$result" || rc=$?
  cat "$result"
  if ! node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(r.status==="Accepted"?0:1)' "$result" 2>/dev/null; then
    id="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).id||"")}catch{}' "$result")"
    if [ -n "$id" ]; then
      xcrun notarytool log "$id" --apple-id "$APPLE_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" || true
    fi
    fail "Notarization of $(basename "$file") was not accepted (exit $rc)"
  fi
  [ "$rc" -eq 0 ] || fail "notarytool failed for $(basename "$file") (exit $rc)"
}

staple() {
  local item="$1" i
  for i in 1 2 3 4 5; do
    if xcrun stapler staple "$item"; then
      xcrun stapler validate "$item"
      return 0
    fi
    if [ "$i" -lt 5 ]; then sleep 15; fi
  done
  fail "Could not staple $(basename "$item")"
}

sign_developer() {
  codesign --force --options runtime --timestamp \
    --entitlements "$ENTITLEMENTS" \
    --keychain "$MAC_SIGNING_KEYCHAIN" \
    --sign "$MAC_SIGNING_IDENTITY" "$1"
}

verify_app() {
  local app="$1"
  echo "== codesign --verify --deep --strict: $app"
  codesign --verify --deep --strict --verbose=2 "$app"
  codesign --display --verbose=4 "$app" 2>&1
  codesign --display --entitlements - --xml "$app" 2>/dev/null || true
  echo
  echo "== spctl -a -vv: $app"
  if spctl -a -vv "$app"; then
    echo "Gatekeeper accepted the app."
  else
    if [ "$MODE" = developer-id ]; then
      fail "Gatekeeper rejected the notarized app"
    fi
    echo "Expected for an ad-hoc build: the signature is valid, but macOS still warns that the developer is unidentified."
  fi
  if [ "$MODE" = developer-id ]; then
    xcrun stapler validate "$app"
    local info
    info="$(codesign --display --verbose=4 "$app" 2>&1)"
    case "$info" in *"TeamIdentifier=$APPLE_TEAM_ID"*) ;; *) fail "Unexpected signing team" ;; esac
    case "$info" in *"runtime"*) ;; *) fail "Hardened runtime is missing" ;; esac
  fi
}

sign_app() {
  local app="$1"
  [ -d "$app" ] || fail "App not found: $app"
  if [ "$MODE" = adhoc ]; then
    echo "Ad-hoc signing $app"
    codesign --force --deep --sign - "$app"
    verify_app "$app"
    return
  fi

  echo "Developer ID signing $app"
  make_work
  # Sign nested Mach-O files first, then nested bundles, from the deepest level outward.
  node - "$app" > "$WORK/targets" <<'NODE'
const fs = require('fs');
const path = require('path');
const app = process.argv[2];
const files = [];
const bundles = [];
const bundleName = /\.(app|framework|xpc|bundle|plugin|appex)$/i;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (bundleName.test(entry.name)) bundles.push(p);
      walk(p);
    } else if (entry.isFile()) {
      const fd = fs.openSync(p, 'r');
      const b = Buffer.alloc(8);
      let n = 0;
      try { n = fs.readSync(fd, b, 0, 8, 0); } finally { fs.closeSync(fd); }
      if (n < 8) continue;
      const m = b.readUInt32BE(0);
      // 0xcafebabe is also a Java class file; universal binaries have a small architecture count.
      if ([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe].includes(m) ||
          ((m === 0xcafebabe || m === 0xcafebabf) && b.readUInt32BE(4) > 0 && b.readUInt32BE(4) < 20)) {
        files.push(p);
      }
    }
  }
}
walk(app);

// The main executable of a bundle is signed together with that bundle.
const mains = new Set();
for (const bundle of [app, ...bundles]) {
  const name = path.basename(bundle).replace(/\.[^.]+$/, '');
  for (const candidate of [path.join(bundle, 'Contents', 'MacOS', name), path.join(bundle, name)]) {
    try { mains.add(fs.realpathSync(candidate)); } catch {}
  }
  if (bundle.endsWith('.framework')) {
    const versions = path.join(bundle, 'Versions');
    if (fs.existsSync(versions)) {
      for (const v of fs.readdirSync(versions)) {
        try { mains.add(fs.realpathSync(path.join(versions, v, name))); } catch {}
      }
    }
  }
}
const depth = p => p.split(path.sep).length;
files.sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
bundles.sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
for (const p of [...files.filter(p => !mains.has(fs.realpathSync(p))), ...bundles]) process.stdout.write(p + '\0');
NODE
  local target
  while IFS= read -r -d '' target; do
    sign_developer "$target"
  done < "$WORK/targets"
  sign_developer "$app"
  codesign --verify --deep --strict --verbose=2 "$app"

  ditto -c -k --sequesterRsrc --keepParent "$app" "$WORK/app.zip"
  notarize "$WORK/app.zip" app
  staple "$app"
  verify_app "$app"
}

finish() {
  local app="$1" arch="$2"
  [ -d "$app" ] || fail "App not found: $app"
  make_work
  local zipdir="$ROOT/out/make/zip/darwin/$arch"
  local dmg="$ROOT/out/make/dmg/$arch/Autonomous-macOS-$arch.dmg"
  [ -f "$dmg" ] || fail "DMG not found: $dmg"

  shopt -s nullglob
  local zips=("$zipdir"/*.zip)
  [ "${#zips[@]}" -eq 1 ] || fail "Expected one ZIP in $zipdir, found ${#zips[@]}"
  local zip="${zips[0]}"

  # Recreate the distributed ZIP with ditto, which preserves symlinks and the signed bundle.
  rm -f "$zip"
  ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"

  if [ "$MODE" = developer-id ]; then
    codesign --force --timestamp --keychain "$MAC_SIGNING_KEYCHAIN" --sign "$MAC_SIGNING_IDENTITY" "$dmg"
    notarize "$dmg" dmg
    staple "$dmg"
  fi

  echo "== Verifying DMG: $dmg"
  if [ "$MODE" = developer-id ]; then codesign --verify --strict --verbose=2 "$dmg"; fi
  hdiutil verify "$dmg"
  local mount="$WORK/mount"
  mkdir -p "$mount"
  hdiutil attach "$dmg" -readonly -nobrowse -mountpoint "$mount" -quiet
  MOUNTED="$mount"
  verify_app "$mount/$(basename "$app")"
  hdiutil detach "$mount" -quiet
  MOUNTED=""

  echo "== Verifying ZIP: $zip"
  mkdir -p "$WORK/unzipped"
  ditto -x -k "$zip" "$WORK/unzipped"
  verify_app "$WORK/unzipped/$(basename "$app")"

  if [ "$MODE" = developer-id ]; then
    xcrun stapler validate "$dmg"
    spctl -a -vv -t open --context context:primary-signature "$dmg"
  fi
}

case "${1:-}" in
  app) sign_app "${2:?app path required}" ;;
  finish) finish "${2:?app path required}" "${3:?architecture required}" ;;
  *) fail "Usage: mac-sign.sh app <Autonomous.app> | finish <Autonomous.app> <arm64|x64>" ;;
esac
