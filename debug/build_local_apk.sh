#!/usr/bin/env bash
# Local equivalent of .github/workflows/fork-debug-apk.yml: builds the debug arm64 APK
# as com.davezig.readestinspect ("Readest Inspect"), with the narration debug hook.
# Tools live on the ReadestBuild disk image and in Homebrew (JDK 17, command-line tools).
# Usage: debug/build_local_apk.sh [output-dir]
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
APP="$REPO/apps/readest-app"
OUT="${1:-$HOME/Downloads/readest-inspect-apk}"
IMAGE=/Volumes/ReadestBuild

if [ ! -d "$IMAGE/android-sdk/ndk/28.2.13676358" ]; then
  echo "ReadestBuild image or NDK 28.2.13676358 missing; mount the image first" >&2
  exit 1
fi

export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME="$IMAGE/android-sdk"
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
export CARGO_HOME="$IMAGE/rust/cargo"
export RUSTUP_HOME="$IMAGE/rust/rustup"
export PATH="$CARGO_HOME/bin:$HOME/.local/bin:$PATH"
export NEXT_PUBLIC_NARRATION_DEBUG=1

cd "$APP"

# Same sequence as the workflow: regenerate the Android project (this creates the
# untracked Gradle wrapper), restore tracked files, then apply the package edits.
GRADLE=src-tauri/gen/android/app/build.gradle.kts
restore() {
  git -C "$REPO" checkout -- apps/readest-app
  git -C "$REPO" clean -fdq -- apps/readest-app/src-tauri/gen/android
}
trap restore EXIT
rm -rf src-tauri/gen/android
pnpm tauri android init
pnpm tauri icon ../../data/icons/readest-book.png
git -C "$REPO" checkout -- apps/readest-app
perl -0pi -e 's/applicationId = "com\.davezig\.readest"/applicationId = "com.davezig.readestinspect"/' "$GRADLE"
perl -0pi -e 's/(getByName\("debug"\) \{\n)/$1            resValue("string", "app_name", "Readest Inspect")\n/' "$GRADLE"
grep -q 'applicationId = "com.davezig.readestinspect"' "$GRADLE" || { echo "package not replaced" >&2; exit 1; }
grep -q 'resValue("string", "app_name", "Readest Inspect")' "$GRADLE" || { echo "label not set" >&2; exit 1; }

pnpm --filter @readest/readest-app setup-vendors
pnpm tauri android build --debug -t aarch64

apk=$(find src-tauri/gen/android/app/build/outputs/apk -name '*-debug.apk' | head -n 1)
test -n "$apk"
mkdir -p "$OUT"
cp "$apk" "$OUT/Readest_Inspect_local_debug_arm64.apk"
echo "APK: $OUT/Readest_Inspect_local_debug_arm64.apk"
