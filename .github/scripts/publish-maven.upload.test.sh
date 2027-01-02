#!/usr/bin/env bash
# Upload checks for publish-maven.sh `github` and `central`, run against a fake
# curl and sleep on PATH, so no Gradle and no network are needed (test.yml,
# linux-android). A GitHub re-run after a failed upload must not re-send the
# files already there. A Central timeout must name the deployment id, so the
# operator can check it in the Portal before re-running.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/.github/scripts/publish-maven.sh"
WORK="$(mktemp -d)"
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

fail() {
  echo "::error::$*" >&2
  exit 1
}

ok() {
  echo "ok: $*"
}

OUT="$WORK/out"
DIR="$OUT/repo/io/github/anderscan/ekrooh/bare-host/1.0.0"
mkdir -p "$DIR" "$WORK/bin"
for f in bare-host-1.0.0.aar bare-host-1.0.0.module bare-host-1.0.0.pom \
  bare-host-1.0.0.pom.asc bare-host-1.0.0.pom.md5 bare-host-1.0.0.pom.sha1; do
  echo "$f" >"$DIR/$f"
done
: >"$OUT/bundle.zip"
: >"$WORK/uploaded"
: >"$WORK/calls.log"

# Fake curl: logs its args; PUTs succeed unless FAIL_PUT matches the URL; HEAD
# succeeds only for URLs already uploaded; Central answers upload and status.
cat >"$WORK/bin/curl" <<'EOF'
#!/usr/bin/env bash
state="$FAKE_STATE"
args="$*"
url="${@: -1}"
printf '%s\n' "$args" >>"$state/calls.log"
if [[ "$args" == *--upload-file* ]]; then
  if [ -n "${FAIL_PUT:-}" ] && [[ "$url" == *"$FAIL_PUT" ]]; then
    exit 22
  fi
  echo "$url" >>"$state/uploaded"
  exit 0
fi
if [[ "$args" == *-fsSI* ]]; then
  grep -qxF "$url" "$state/uploaded" && exit 0
  exit 22
fi
case "$url" in
  *maven-metadata.xml) exit 22 ;;
  *"/upload?"*) echo 3f2a1b4c-0000-4000-8000-000000000001; exit 0 ;;
  *"/status?"*)
    [ -z "${FAIL_STATUS:-}" ] || exit 56
    if [ -n "${STATUS_BODY+x}" ]; then printf '%s\n' "$STATUS_BODY"; else echo '{"deploymentState":"VALIDATING"}'; fi
    exit 0
    ;;
esac
exit 22
EOF
cat >"$WORK/bin/sleep" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$WORK/bin/curl" "$WORK/bin/sleep"
export FAKE_STATE="$WORK"
export PATH="$WORK/bin:$PATH"

# Case 1: a run dies on the .module PUT; the re-run must skip the .aar.
if FAIL_PUT=bare-host-1.0.0.module GITHUB_TOKEN=x "$SCRIPT" github "$OUT" bare-host 1.0.0 >/dev/null 2>&1; then
  fail "github run 1 should fail on the .module PUT"
fi
ok "github run 1 failed on the .module PUT"

: >"$WORK/calls.log"
GITHUB_TOKEN=x "$SCRIPT" github "$OUT" bare-host 1.0.0 >/dev/null
if grep -q -- '--upload-file .*bare-host-1.0.0\.aar' "$WORK/calls.log"; then
  fail "github re-run re-sent bare-host-1.0.0.aar"
fi
grep -q -- '--upload-file .*bare-host-1.0.0\.module' "$WORK/calls.log" ||
  fail "github re-run did not send bare-host-1.0.0.module"
grep -q -- '--upload-file .*bare-host-1.0.0\.pom' "$WORK/calls.log" ||
  fail "github re-run did not send bare-host-1.0.0.pom"
ok "github re-run skipped the .aar and sent the .module and .pom"

# The POM goes last: its signature and checksums must be sent before it.
last_upload="$(grep -o -- '--upload-file [^ ]*' "$WORK/calls.log" | tail -n 1)"
[ "$last_upload" = "--upload-file $DIR/bare-host-1.0.0.pom" ] ||
  fail "github run sent '$last_upload' last, expected the .pom"
ok "github uploads the .pom after its .asc, .md5 and .sha1"

# Case 2: the Central poll never publishes; the timeout must name the deployment.
ERR="$WORK/central.err"
if SONATYPE_USERNAME=u SONATYPE_PASSWORD=p "$SCRIPT" central "$OUT" bare-host 1.0.0 >/dev/null 2>"$ERR"; then
  fail "central should time out (fake status stays VALIDATING)"
fi
grep -q '3f2a1b4c-0000-4000-8000-000000000001' "$ERR" ||
  fail "central timeout message does not name the deployment id"
grep -q 'before re-running' "$ERR" ||
  fail "central timeout message does not tell the operator to check the deployment before re-running"
ok "central timeout names deployment 3f2a1b4c-0000-4000-8000-000000000001 and says what to do"

# Case 3: the upload succeeds but a status call fails; the exit must be non-zero
# and the message must name the deployment and say to check the Portal first.
: >"$WORK/calls.log"
ERR="$WORK/central-status.err"
if FAIL_STATUS=1 SONATYPE_USERNAME=u SONATYPE_PASSWORD=p "$SCRIPT" central "$OUT" bare-host 1.0.0 >/dev/null 2>"$ERR"; then
  fail "central should fail when the status call fails"
fi
grep -q '3f2a1b4c-0000-4000-8000-000000000001' "$ERR" ||
  fail "central status-failure message does not name the deployment id"
grep -q 'before re-running' "$ERR" ||
  fail "central status-failure message does not tell the operator to check the deployment before re-running"
ok "central status failure names deployment 3f2a1b4c-0000-4000-8000-000000000001 and says what to do"

# Case 4: a 200 status that is not JSON, empty, or has no state must die with the
# same Portal message, not a jq error or a bare state error.
for body in '<html>503</html>' '' '{}'; do
  : >"$WORK/calls.log"
  ERR="$WORK/central-body.err"
  if STATUS_BODY="$body" SONATYPE_USERNAME=u SONATYPE_PASSWORD=p "$SCRIPT" central "$OUT" bare-host 1.0.0 >/dev/null 2>"$ERR"; then
    fail "central should fail when the status body is '$body'"
  fi
  grep -q '3f2a1b4c-0000-4000-8000-000000000001' "$ERR" ||
    fail "central status body '$body': message does not name the deployment id"
  grep -q 'Check it in the Central Portal' "$ERR" ||
    fail "central status body '$body': message does not say to check the Portal"
  grep -q 'before re-running' "$ERR" ||
    fail "central status body '$body': message does not say to check before re-running"
done
ok "central non-JSON, empty and state-less status bodies die with the Portal check message"

echo "publish-maven.sh uploads: all checks passed"
