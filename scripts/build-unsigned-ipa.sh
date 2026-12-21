#!/usr/bin/env bash
set -euo pipefail

# Build an unsigned standalone Release iOS .ipa on macOS (for Sideloadly / SideStore / AltStore).
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

VERSION="$(node -e "console.log(require('./app.json').expo.version || '1.0.0')")"
BUNDLE_ID="$(node -e "console.log(require('./app.json').expo.ios?.bundleIdentifier || 'com.thousander.easyread')")"
OUT_DIR="$ROOT_DIR/releases"
OUT_IPA="$OUT_DIR/EasyRead-${VERSION}.ipa"
STAGE_DIR="/tmp/easyread-ipa-stage"

echo "==> 1/4 Expo prebuild (iOS)"
EXPO_NO_TELEMETRY=1 ./node_modules/.bin/expo prebuild --platform ios --clean --no-install

echo "==> 2/4 CocoaPods install"
(cd ios && pod install)

echo "==> 3/4 Xcode unsigned Release build (iphoneos / arm64)"
xcodebuild \
  -workspace ios/app.xcworkspace \
  -scheme app \
  -configuration Release \
  -sdk iphoneos \
  -derivedDataPath ios/build \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY=""

echo "==> 4/4 Packaging unsigned IPA -> $OUT_IPA"
rm -rf "$STAGE_DIR" "$OUT_IPA"
mkdir -p "$STAGE_DIR/Payload" "$OUT_DIR"
ditto ios/build/Build/Products/Release-iphoneos/app.app "$STAGE_DIR/Payload/app.app"
plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$STAGE_DIR/Payload/app.app/Info.plist"

(cd "$STAGE_DIR" && zip -ry -q "$OUT_IPA" Payload)
rm -rf "$STAGE_DIR"

echo "==> Done! Built: $OUT_IPA"
ls -lh "$OUT_IPA"
