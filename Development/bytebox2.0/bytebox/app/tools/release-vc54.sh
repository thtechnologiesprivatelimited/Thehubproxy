#!/bin/bash
# One-shot signed release build for ByteBox 1.0.7 (vc54).
# Run this the moment the Samsung SSD ("Macintiosh") is plugged in.
set -euo pipefail

SSD_JKS="/Volumes/Macintiosh/Abhisheks-MacBook-Air_macOS-26.3.1_8-Apr-2026/KeySigning/bytebox-release.jks"
HOME_JKS="$HOME/.keys/bytebox/bytebox-release.jks"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
EXPECTED_SHA1="EE:17:53:B1:74:B0:5D:2E:34:E9:F5:15:D4:A7:7B:2C:AF:87:FC:98"

# 1) Durable keystore home (survives the SSD leaving again).
if [ ! -f "$HOME_JKS" ]; then
  [ -f "$SSD_JKS" ] || { echo "SSD keystore not found: $SSD_JKS"; exit 1; }
  mkdir -p "$(dirname "$HOME_JKS")"
  cp "$SSD_JKS" "$HOME_JKS"
  chmod 600 "$HOME_JKS"
  echo "keystore copied to $HOME_JKS"
fi

# 2) Verify it's the real upload key before wasting a build.
SHA1=$(keytool -list -v -keystore "$HOME_JKS" -storepass bytebox123 -alias bytebox | grep "SHA1:" | tr -d ' \t' | sed 's/SHA1://')
[ "$SHA1" = "$(echo "$EXPECTED_SHA1" | tr -d ' ')" ] || { echo "WRONG KEY: $SHA1"; exit 1; }
echo "keystore fingerprint verified: EE:17:53…"

# 3) Build (key.properties already points at $HOME_JKS).
export ANDROID_HOME="$HOME/Library/Android/sdk" ANDROID_SDK_ROOT="$HOME/Library/Android/sdk"
cd "$REPO"
flutter build appbundle --release

# 4) Post-build verification: signature, package, version, no install perm, prod API.
# NB: macOS/BSD `strings` cannot read stdin — extract to temp files first.
AAB="$REPO/build/app/outputs/bundle/release/app-release.aab"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
# (grep -q in a pipeline + pipefail = SIGPIPE false-failures; grep plain files instead)
unzip -p "$AAB" base/manifest/AndroidManifest.xml > "$TMP/manifest.pb"
unzip -p "$AAB" base/lib/arm64-v8a/libapp.so > "$TMP/libapp.so"
strings "$TMP/manifest.pb" > "$TMP/manifest.txt"
strings "$TMP/libapp.so" > "$TMP/libapp.txt"
keytool -printcert -jarfile "$AAB" > "$TMP/cert.txt"
grep -q "$EXPECTED_SHA1" "$TMP/cert.txt" || { echo "AAB signed with wrong key!"; exit 1; }
grep -q "REQUEST_INSTALL_PACKAGES" "$TMP/manifest.txt" && { echo "install perm leaked back!"; exit 1; }
grep -q "api.byteboxapp.com" "$TMP/libapp.txt" || { echo "prod API URL missing!"; exit 1; }
grep -q "localhost:8080" "$TMP/libapp.txt" && { echo "localhost leaked back!"; exit 1; }

VER=$(grep '^version:' "$REPO/pubspec.yaml" | awk '{print $2}' | tr '+' '-')
DEST="$HOME/Desktop/bytebox-com.byteboxapp.com-v$VER-release.aab"
cp "$AAB" "$DEST"
echo ""
echo "✅ SIGNED + VERIFIED: $DEST"
echo "Upload: Play Console → Production → Create new release → drop the .aab → roll out."
