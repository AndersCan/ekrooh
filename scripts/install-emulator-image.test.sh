#!/usr/bin/env bash
# Tests install-emulator-image.sh with a stub sdkmanager.
# Stub env: STUB_OUT is printed, STUB_EXIT is the exit code, STUB_IMAGE sets
# what an install leaves behind: "full" (system.img + source.properties),
# "partial" (system.img only), "props" (source.properties only) or "none".
# expect takes a preseed for the image dir: "full", "partial" or "none".
set -uo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/sdk" "$tmp/runner"

cat > "$tmp/bin/sdkmanager" <<'STUB'
#!/usr/bin/env bash
image="$ANDROID_HOME/system-images/android-35/google_apis/x86_64"
case "$*" in
  *--licenses*) exit 0 ;;
  *--list_installed*)
    [ -f "$image/source.properties" ] && echo "system-images;android-35;google_apis;x86_64 | 1 | image"
    exit 0 ;;
esac
[ -n "${STUB_OUT:-}" ] && echo "$STUB_OUT"
case "${STUB_IMAGE:-none}" in
  full)
    mkdir -p "$image"
    : > "$image/system.img"
    : > "$image/source.properties" ;;
  partial)
    mkdir -p "$image"
    : > "$image/system.img" ;;
  props)
    mkdir -p "$image"
    : > "$image/source.properties" ;;
esac
exit "${STUB_EXIT:-0}"
STUB
chmod +x "$tmp/bin/sdkmanager"

failures=0
image="$tmp/sdk/system-images/android-35/google_apis/x86_64"

# expect <want-exit: 0|1> <name> <preseed> [STUB_* env...]
expect() {
  local want="$1" name="$2" preseed="$3"
  shift 3
  rm -rf "$tmp/sdk/system-images"
  case "$preseed" in
    full) mkdir -p "$image"; : > "$image/system.img"; : > "$image/source.properties" ;;
    partial) mkdir -p "$image"; : > "$image/system.img" ;;
  esac
  if env PATH="$tmp/bin:$PATH" ANDROID_HOME="$tmp/sdk" RUNNER_TEMP="$tmp/runner" "$@" \
    "$root/install-emulator-image.sh" >/dev/null 2>&1; then got=0; else got=1; fi
  if [ "$got" != "$want" ]; then
    echo "FAIL: $name (exit nonzero=$got, want $want)"
    failures=$((failures + 1))
  fi
}

# expect_removed <name>: after a failure the image dir must be gone, so the
# cache never saves it.
expect_removed() {
  if [ -e "$image" ]; then
    echo "FAIL: $1 (image dir kept after failure)"
    failures=$((failures + 1))
  fi
}

expect 0 "clean install passes" none STUB_IMAGE=full
expect 1 "zip error with exit 0 fails" none STUB_IMAGE=full STUB_OUT="Warning: An error occurred while preparing SDK package X: Error reading Zip content from a SeekableByteChannel."
expect_removed "zip error with exit 0"
expect 1 "An error occurred alone fails" none STUB_IMAGE=full STUB_OUT="An error occurred"
expect_removed "An error occurred alone"
expect 1 "no image after install fails" none STUB_IMAGE=none
expect_removed "no image after install"
expect 1 "install exit nonzero without image fails" none STUB_IMAGE=none STUB_EXIT=1
expect 1 "truncated image (no source.properties) fails" none STUB_IMAGE=partial
expect_removed "truncated image"
expect 1 "install leaves only source.properties fails" none STUB_IMAGE=props
expect_removed "source.properties only"
expect 1 "partial cache restore is reinstalled and still bad" partial STUB_IMAGE=partial
expect_removed "partial cache restore"
expect 0 "partial cache restore reinstalled when install is whole" partial STUB_IMAGE=full
expect 0 "whole cache restore skips install" full STUB_IMAGE=none STUB_OUT="Error reading Zip content" STUB_EXIT=1

[ "$failures" -eq 0 ] && echo "all passed"
exit "$failures"
