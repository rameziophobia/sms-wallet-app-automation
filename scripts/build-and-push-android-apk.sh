#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android_sms_sync"
APK_PATH="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
PACKAGE_NAME="com.example.walletsync"
DEVICE_SERIAL="${ANDROID_SERIAL:-}"
LAUNCH_APP=0
MAX_SUPPORTED_JAVA_MAJOR=23
ADB_BIN="${ADB:-}"

usage() {
  cat <<'USAGE'
Usage: scripts/build-and-push-android-apk.sh [--device SERIAL] [--launch]

Builds the Android debug APK and installs it on a connected phone with adb.

Options:
  --device SERIAL  Install to a specific adb device. Same as ANDROID_SERIAL.
  --launch         Start the app after installing.
  -h, --help       Show this help.

Examples:
  scripts/build-and-push-android-apk.sh
  scripts/build-and-push-android-apk.sh --device R58N123456A --launch
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --device)
      if [[ $# -lt 2 || "$2" == --* ]]; then
        echo "Missing value for --device." >&2
        exit 2
      fi
      DEVICE_SERIAL="$2"
      shift 2
      ;;
    --launch)
      LAUNCH_APP=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

command_exists() {
  command -v "$1" >/dev/null 2>&1
}

java_major_version() {
  local java_bin="${1:-java}"
  "$java_bin" -version 2>&1 | awk -F '"' '/version/ {
    split($2, parts, ".")
    if (parts[1] == "1") print parts[2]
    else print parts[1]
    exit
  }'
}

is_compatible_java_major() {
  local major="$1"
  [[ "$major" =~ ^[0-9]+$ && "$major" -ge 17 && "$major" -le "$MAX_SUPPORTED_JAVA_MAJOR" ]]
}

try_java_home() {
  local candidate="$1"
  local candidate_major

  if [[ -z "$candidate" || ! -x "$candidate/bin/java" ]]; then
    return 1
  fi

  candidate_major="$(java_major_version "$candidate/bin/java")"
  if ! is_compatible_java_major "$candidate_major"; then
    return 1
  fi

  export JAVA_HOME="$candidate"
  export PATH="$JAVA_HOME/bin:$PATH"
  return 0
}

select_compatible_java() {
  local major
  major=""

  if command_exists java; then
    major="$(java_major_version)"

    if is_compatible_java_major "$major"; then
      return
    fi
  fi

  if command_exists /usr/libexec/java_home; then
    local version
    local candidate

    for version in "17*" "21*" "23*"; do
      candidate="$(/usr/libexec/java_home -v "$version" 2>/dev/null || true)"
      if try_java_home "$candidate"; then
        return
      fi
    done
  fi

  if command_exists brew; then
    local formula
    local prefix

    for formula in openjdk@17 openjdk@21 openjdk; do
      prefix="$(brew --prefix "$formula" 2>/dev/null || true)"
      if try_java_home "$prefix/libexec/openjdk.jdk/Contents/Home"; then
        return
      fi
      if try_java_home "$prefix"; then
        return
      fi
    done
  fi

  cat >&2 <<EOF
Current Java version is ${major:-unknown}, which this Android Gradle/Kotlin setup may not parse.
Install JDK 17 or 21 and rerun, or set JAVA_HOME before running this script.
EOF
  exit 1
}

select_adb() {
  if [[ -n "$ADB_BIN" && -x "$ADB_BIN" ]]; then
    return
  fi

  if command_exists adb; then
    ADB_BIN="$(command -v adb)"
    return
  fi

  local candidate
  local candidates=(
    "${ANDROID_HOME:-}/platform-tools/adb"
    "${ANDROID_SDK_ROOT:-}/platform-tools/adb"
    "$HOME/Library/Android/sdk/platform-tools/adb"
    "/opt/homebrew/share/android-commandlinetools/platform-tools/adb"
    "/usr/local/share/android-commandlinetools/platform-tools/adb"
  )

  for candidate in "${candidates[@]}"; do
    if [[ -x "$candidate" ]]; then
      ADB_BIN="$candidate"
      export PATH="$(dirname "$ADB_BIN"):$PATH"
      return
    fi
  done

  echo "adb was not found. Install Android platform-tools and make sure adb is on PATH." >&2
  exit 1
}

select_android_sdk() {
  local candidate
  local candidates=(
    "${ANDROID_HOME:-}"
    "${ANDROID_SDK_ROOT:-}"
    "$(cd "$(dirname "$ADB_BIN")/.." && pwd)"
    "$HOME/Library/Android/sdk"
    "/opt/homebrew/share/android-commandlinetools"
    "/usr/local/share/android-commandlinetools"
  )

  for candidate in "${candidates[@]}"; do
    if [[ -d "$candidate/platforms/android-35" && -d "$candidate/build-tools" ]]; then
      export ANDROID_HOME="$candidate"
      export ANDROID_SDK_ROOT="$candidate"
      export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
      return
    fi
  done

  cat >&2 <<'EOF'
Android SDK API 35 was not found.
Install Android platform/build tools for API 35, or set ANDROID_HOME before running this script.
EOF
  exit 1
}

adb_args=()
if [[ -n "$DEVICE_SERIAL" ]]; then
  adb_args=(-s "$DEVICE_SERIAL")
fi

require_single_device() {
  if [[ -n "$DEVICE_SERIAL" ]]; then
    return
  fi

  local device_count
  device_count="$("$ADB_BIN" devices | awk 'NR > 1 && $2 == "device" { count++ } END { print count + 0 }')"

  case "$device_count" in
    0)
      echo "No adb device found. Connect your phone, enable USB debugging, and accept the trust prompt." >&2
      exit 1
      ;;
    1)
      return
      ;;
    *)
      echo "Multiple adb devices found. Pass --device SERIAL or set ANDROID_SERIAL." >&2
      "$ADB_BIN" devices >&2
      exit 1
      ;;
  esac
}

select_compatible_java
select_adb
select_android_sdk
require_single_device

echo "Building debug APK..."
(cd "$ANDROID_DIR" && ./gradlew :app:assembleDebug)

if [[ ! -f "$APK_PATH" ]]; then
  echo "Expected APK was not created: $APK_PATH" >&2
  exit 1
fi

echo "Installing $APK_PATH..."
"$ADB_BIN" "${adb_args[@]}" install -r "$APK_PATH"

if [[ "$LAUNCH_APP" -eq 1 ]]; then
  echo "Launching $PACKAGE_NAME..."
  "$ADB_BIN" "${adb_args[@]}" shell monkey -p "$PACKAGE_NAME" -c android.intent.category.LAUNCHER 1 >/dev/null
fi

echo "Done."
