#!/bin/sh
# Dev helper: build web + APK and install on the running emulator/device.
set -e
cd "$(dirname "$0")/.."
npx vite build >/dev/null
node scripts/android-assets.cjs >/dev/null
npx cap sync android >/dev/null 2>&1
JDK21=$(ls -d ~/.gradle/jdks/*21* 2>/dev/null | grep -v lock | head -1)
(cd android && JAVA_HOME="$(cygpath -w "$JDK21")" ./gradlew.bat assembleDebug --console=plain -q > build.log 2>&1) || { grep -E "error:|What went wrong" -A3 android/build.log | head -20; exit 1; }
"$LOCALAPPDATA/Android/Sdk/platform-tools/adb" install -r android/app/build/outputs/apk/debug/app-debug.apk | tail -1
