#!/bin/bash
# 组装 .app（不联网：直接复用 node_modules 里已下载好的 Electron 运行时）
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
APP="$ROOT/dist/DouyinWidget.app"
rm -rf "$ROOT/dist"
mkdir -p "$ROOT/dist"
cp -R "$ROOT/node_modules/electron/dist/Electron.app" "$APP"

cd "$APP/Contents"
mv MacOS/Electron MacOS/DouyinWidget
rm -f Resources/default_app.asar
mkdir -p Resources/app
cp "$ROOT/package.json" "$ROOT/main.js" "$ROOT/preload.js" Resources/app/
cp -R "$ROOT/lib" "$ROOT/renderer" Resources/app/
mkdir -p Resources/app/scripts
cp "$ROOT/scripts/cli.js" Resources/app/scripts/
cp "$ROOT/assets/icon.icns" Resources/icon.icns

node -e '
const fs=require("fs");const p="Resources/app/package.json";
const j=JSON.parse(fs.readFileSync(p,"utf8"));
fs.writeFileSync(p,JSON.stringify({name:j.name,productName:j.productName,version:j.version,main:j.main},null,2));
'

plutil -replace CFBundleExecutable -string DouyinWidget Info.plist
plutil -replace CFBundleIdentifier -string local.douyin.widget Info.plist
plutil -replace CFBundleIconFile -string icon Info.plist
plutil -replace CFBundleName -string "抖音计时小窗" Info.plist
plutil -replace CFBundleDisplayName -string "抖音计时小窗" Info.plist
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT/package.json")"
plutil -replace CFBundleShortVersionString -string "$VERSION" Info.plist
plutil -replace CFBundleVersion -string "$VERSION" Info.plist

codesign --force --deep --sign - "$APP" >/dev/null 2>&1
echo "built: $APP"
