#!/usr/bin/env bash
# Installs the Android emulator system image and fails unless it is intact.
# sdkmanager can print "Error reading Zip content" for a truncated download
# and still exit 0, so the exit code alone is not trusted. A copy that fails
# the check is deleted, so a bad image is never saved to the Actions cache.
# No retry: a failed download fails the job with the sdkmanager log.
# Env: ANDROID_HOME, RUNNER_TEMP.
set -uo pipefail

package='system-images;android-35;google_apis;x86_64'
image="$ANDROID_HOME/system-images/android-35/google_apis/x86_64"
log="$RUNNER_TEMP/sdk-install.log"

intact() {
  [ -f "$image/system.img" ] && [ -f "$image/source.properties" ] &&
    sdkmanager --list_installed 2>/dev/null | grep -qF "$package"
}

# A restored cache hit is already whole: skip the download.
if intact; then
  echo "system image OK (restored from cache)"
  exit 0
fi

(yes || true) | sdkmanager --licenses > /dev/null 2>&1 || true
sdkmanager --install "$package" --channel=0 > "$log" 2>&1 || true

if grep -qE "An error occurred|Error reading Zip content" "$log" || ! intact; then
  cat "$log"
  rm -rf "$image"
  echo "::error::system image install is incomplete; sdkmanager can exit 0 on a truncated download. Not cached."
  exit 1
fi
echo "system image OK"
