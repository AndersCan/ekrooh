#!/usr/bin/env bash
# Tests install-emulator-image.sh with a stub sdkmanager. The stub prints
# $STUB_OUT, exits $STUB_EXIT, and creates system.img when STUB_IMAGE=1.
set -uo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/sdk" "$tmp/runner"

cat > "$tmp/bin/sdkmanager" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *--licenses*) exit 0 ;;
esac
[ -n "${STUB_OUT:-}" ] && echo "$STUB_OUT"
if [ "${STUB_IMAGE:-0}" = 1 ]; then
  mkdir -p "$ANDROID_HOME/system-images/android-35/google_apis/x86_64"
  : > "$ANDROID_HOME/system-images/android-35/google_apis/x86_64/system.img"
fi
exit "${STUB_EXIT:-0}"
STUB
chmod +x "$tmp/bin/sdkmanager"

failures=0
expect() {
  local want="$1" name="$2"
  shift 2
  rm -rf "$tmp/sdk/system-images"
  if env PATH="$tmp/bin:$PATH" ANDROID_HOME="$tmp/sdk" RUNNER_TEMP="$tmp/runner" "$@" \
    "$root/install-emulator-image.sh" >/dev/null 2>&1; then got=0; else got=1; fi
  if [ "$got" != "$want" ]; then
    echo "FAIL: $name (exit nonzero=$got, want $want)"
    failures=$((failures + 1))
  fi
}

expect 0 "clean install passes" STUB_IMAGE=1
expect 1 "zip error with exit 0 fails" STUB_IMAGE=1 STUB_OUT="Warning: An error occurred while preparing SDK package X: Error reading Zip content from a SeekableByteChannel."
expect 1 "An error occurred alone fails" STUB_IMAGE=1 STUB_OUT="An error occurred"
expect 1 "no system.img fails" STUB_IMAGE=0
expect 1 "install exit nonzero without image fails" STUB_IMAGE=0 STUB_EXIT=1

[ "$failures" -eq 0 ] && echo "all passed"
exit "$failures"
