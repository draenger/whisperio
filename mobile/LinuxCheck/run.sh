#!/usr/bin/env bash
# Checks the iOS code on Linux, without a Mac. Fails on a syntax error, a compile error, a failed
# test, or when no test ran.
#
#   1. Syntax of every Swift file under mobile/.
#   2. Compiles WhisperioKit and the part of the app engine listed below, against the stand-ins in
#      Stubs/ and AppShims/, and runs the WhisperioKit tests and Tests/AppEngineTests.
#
# What it cannot tell: whether the screens compile, and how real Apple frameworks behave.
#
# Usage: mobile/LinuxCheck/run.sh    (needs Docker, or Linux with Swift 6.1+)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mobile="$(dirname "$here")"

if [[ "$(uname -s)" != Linux ]] || ! command -v swift >/dev/null; then
  exec docker run --rm --network none -v "$mobile":/src:ro "${SWIFT_IMAGE:-swift:6.1-noble}" bash /src/LinuxCheck/run.sh
fi

# App files that compile without UIKit, SwiftUI, AVFoundation, SwiftData or the LLM package.
app_engine=(
  AppleIntelligenceService AppleSpeechProvider AssemblyAIProvider AudioStore DeepgramProvider
  DigestPromptStore ElevenLabsProvider FileProtection GroqProvider LocalWhisperModel
  LocalWhisperModelManager LocalWhisperProvider MistralProvider MultipartBody OpenAIChatClient
  OpenAIProvider PresetStore ReplicateProvider SelfHostedProvider SettingsStore TextCleaner
)

echo "== Syntax"
mapfile -d '' files < <(find "$mobile" -name '*.swift' -not -path '*/.build/*' -print0)
printf '%s\0' "${files[@]}" | xargs -0 -n 8 -P "$(nproc)" sh -c '
  for f in "$@"; do swiftc -frontend -parse "$f" || bad=1; done; exit ${bad:-0}' sh
echo "${#files[@]} files parsed"

echo "== Compile and test"
pkg="$(mktemp -d)"
trap 'rm -rf -- "$pkg"' EXIT
mkdir -p "$pkg/Sources/AppEngine" "$pkg/Tests"
cp -R "$here/Package.swift" "$here/Stubs" "$pkg/"
cp -R "$here/Tests/AppEngineTests" "$mobile/WhisperioKit/Tests/WhisperioKitTests" "$pkg/Tests/"
cp -R "$mobile/WhisperioKit/Sources/WhisperioKit" "$pkg/Sources/"
cp "$here"/AppShims/*.swift "$pkg/Sources/AppEngine/"
for name in "${app_engine[@]}"; do
  cp "$mobile/WhisperioApp/Sources/WhisperioApp/Engine/$name.swift" "$pkg/Sources/AppEngine/"
done

# The iCloud store needs SwiftData and CloudKit, which exist only on Apple systems.
mapfile -t apple_only < <(cd "$pkg" && grep -rlE '^import (SwiftData|CoreData|CloudKit)$' Sources/WhisperioKit Tests/WhisperioKitTests | sort)
echo "Left for the Mac (SwiftData, CloudKit):"
for f in "${apple_only[@]}"; do echo "  $f"; rm -- "$pkg/$f"; done

cd "$pkg"
swift build --build-tests
swift test --skip-build 2>&1 | tee test.log
grep -qE 'Test run with [1-9][0-9]* tests?.* passed' test.log || { echo "No Swift Testing tests ran." >&2; exit 1; }
