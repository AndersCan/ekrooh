#!/usr/bin/env bash
# Installs the Android emulator system image and fails unless it is intact.
# sdkmanager can print "Error reading Zip content" for a truncated download
# and still exit 0, so the exit code alone is not trusted.
# Env: ANDROID_HOME, RUNNER_TEMP.
set -uo pipefail

image="$ANDROID_HOME/system-images/android-35/google_apis/x86_64"
log="$RUNNER_TEMP/sdk-install.log"

(yes || true) | sdkmanager --licenses > /dev/null 2>&1 || true
sdkmanager --install 'system-images;android-35;google_apis;x86_64' --channel=0 > "$log" 2>&1 || true

if grep -qE "An error occurred|Error reading Zip content" "$log" || [ ! -f "$image/system.img" ]; then
  cat "$log"
  echo "::error::system image install is incomplete; sdkmanager can exit 0 on a truncated download"
  exit 1
fi
echo "system image OK"
