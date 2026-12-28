#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${APK_PATH:=android/app/build/outputs/apk/release/app-release.apk}"
: "${E2E_OUT:=$PWD/android-e2e-results}"
: "${E2E_PORT:=8765}"
mkdir -p "$E2E_OUT"
E2E_OUT=$(realpath "$E2E_OUT")
command -v adb >/dev/null
command -v maestro >/dev/null
[[ $(adb devices | awk '$2=="device"{n++} END{print n+0}') == 1 ]] || { echo 'Exactly one dedicated emulator required'; exit 1; }
[[ $(adb shell getprop ro.kernel.qemu | tr -d '\r') == 1 ]] || { echo 'Refusing to erase a physical device'; exit 1; }
[[ $(adb shell getprop persist.sys.locale | tr -d '\r') == en-US || $(adb shell getprop ro.product.locale | tr -d '\r') == en-US ]] || { echo 'Use an en-US emulator'; exit 1; }
[[ -s $APK_PATH ]]
mock_pid=''
cleanup() {
  if [[ -n $mock_pid ]]; then kill "$mock_pid" 2>/dev/null || true; wait "$mock_pid" 2>/dev/null || true; fi
  adb shell cmd connectivity airplane-mode disable >/dev/null 2>&1 || true
  adb shell svc wifi enable >/dev/null 2>&1 || true
}
trap cleanup EXIT
adb install -r "$APK_PATH"
adb shell cmd connectivity airplane-mode disable
adb shell svc wifi disable
adb shell svc data enable
export MAESTRO_CLI_NO_ANALYTICS=1
shopt -s nullglob
flows=(.maestro/flows/*.yaml)
(( ${#flows[@]} > 0 ))
if (( $# > 0 )); then flows=("$@"); fi
status=0
for flow in "${flows[@]}"; do
  name=$(basename "$flow" .yaml)
  dest="$E2E_OUT/$name"
  mkdir -p "$dest"
  : > "$dest/requests.jsonl"
  python3 scripts/android-e2e/mock.py --port "$E2E_PORT" --log "$dest/requests.jsonl" > "$dest/mock.log" 2>&1 &
  mock_pid=$!
  ready=0
  for _ in {1..50}; do
    if kill -0 "$mock_pid" 2>/dev/null && curl -fsS "http://127.0.0.1:$E2E_PORT/health" >/dev/null; then ready=1; break; fi
    sleep .2
  done
  [[ $ready == 1 ]]
  adb logcat -c
  adb shell cmd connectivity airplane-mode disable
  adb shell svc wifi disable
  adb shell svc data enable
  if maestro test --format junit --output "$dest/junit.xml" --debug-output "$dest/debug" \
      -e "MOCK_URL=http://10.0.2.2:$E2E_PORT/v1" \
      -e "MOCK_URL_REGEX=http://10[.]0[.]2[.]2:$E2E_PORT/v1" \
      -e "CONTROL_URL=http://127.0.0.1:$E2E_PORT" "$flow" > "$dest/maestro.log" 2>&1; then
    sleep 3
    python3 scripts/android-e2e/verify.py "$name" "$dest/requests.jsonl" | tee "$dest/contract.log" || status=1
  else
    cat "$dest/maestro.log"
    status=1
  fi
  adb logcat -d > "$dest/logcat.txt" || true
  kill "$mock_pid" 2>/dev/null || true
  wait "$mock_pid" 2>/dev/null || true
  mock_pid=''
done
exit "$status"
