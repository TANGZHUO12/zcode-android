#!/bin/sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
OUT="${1:-$HOME/Desktop/涂鸦Zcode用户统计.app}"

# 本地自用默认 ad-hoc 签名（不写钥匙串、不联网）。如需指定签名：
#   SIGN_IDENTITY="证书名" SIGN_KEYCHAIN="/path/to/keychain-db" scripts/build-app.sh
SIGN_IDENTITY="${SIGN_IDENTITY:--}"
SIGN_KEYCHAIN="${SIGN_KEYCHAIN:-}"

case "$OUT" in
    *.app) ;;
    *)
        echo "Output must be a .app path: $OUT" >&2
        exit 1
        ;;
esac

PARENT="$(dirname "$OUT")"
if [ ! -d "$PARENT" ]; then
    echo "Output directory does not exist: $PARENT" >&2
    exit 1
fi
if [ -e "$OUT" ] || [ -L "$OUT" ]; then
    echo "Refusing to overwrite existing app: $OUT" >&2
    exit 1
fi

echo "Building ZCodeUsage and ZCodeUsageWidget (release)..."
swift build --package-path "$ROOT" -c release --product ZCodeUsage
swift build --package-path "$ROOT" -c release --product ZCodeUsageWidget
BIN_DIR="$(swift build --package-path "$ROOT" -c release --show-bin-path)"

HOST_BIN="$BIN_DIR/ZCodeUsage"
WIDGET_BIN="$BIN_DIR/ZCodeUsageWidget"
for bin in "$HOST_BIN" "$WIDGET_BIN"; do
    if [ ! -x "$bin" ]; then
        echo "Built binary not found: $bin" >&2
        exit 1
    fi
done

STAGE="$(mktemp -d "$PARENT/.zcode-usage-stage.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

APP="$STAGE/ZCodeUsage.app"
CONTENTS="$APP/Contents"
WIDGET="$CONTENTS/PlugIns/ZCodeUsageWidget.appex"
METADATA="$WIDGET/Contents/Resources/Metadata.appintents"
# AppIcon.icns 来自项目素材「ZCode图标-涂鸦配色-五色.png」，不是桌面版当前的黑白图标。
ICON="$ROOT/Packaging/AppIcon.icns"
if [ ! -s "$ICON" ]; then
    echo "App icon not found: $ICON" >&2
    exit 1
fi
mkdir -p "$CONTENTS/MacOS" "$CONTENTS/Resources" "$WIDGET/Contents/MacOS" "$METADATA"

cp "$HOST_BIN" "$CONTENTS/MacOS/ZCodeUsage"
printf 'APPL????' > "$CONTENTS/PkgInfo"
cp "$ROOT/Packaging/ZCodeUsage-Info.plist" "$CONTENTS/Info.plist"
cp "$ICON" "$CONTENTS/Resources/AppIcon.icns"

cp "$WIDGET_BIN" "$WIDGET/Contents/MacOS/ZCodeUsageWidget"
cp "$ROOT/Packaging/ZCodeUsageWidget-Info.plist" "$WIDGET/Contents/Info.plist"
# CLT 没有 Xcode 的 appintentsmetadataprocessor；这里为唯一的无参数 RefreshUsageIntent
# 提供按系统 widget 元数据格式整理的最小静态 Metadata.appintents。
cp "$ROOT/Packaging/WidgetMetadata/extract.actionsdata" "$METADATA/extract.actionsdata"
cp "$ROOT/Packaging/WidgetMetadata/version.json" "$METADATA/version.json"

chmod +x "$CONTENTS/MacOS/ZCodeUsage" "$WIDGET/Contents/MacOS/ZCodeUsageWidget"

sign_bundle() {
    bundle="$1"
    entitlements="$2"
    if [ -n "$SIGN_KEYCHAIN" ] && [ -n "$entitlements" ]; then
        codesign --force --keychain "$SIGN_KEYCHAIN" --sign "$SIGN_IDENTITY" \
            --entitlements "$entitlements" --timestamp=none "$bundle"
    elif [ -n "$SIGN_KEYCHAIN" ]; then
        codesign --force --keychain "$SIGN_KEYCHAIN" --sign "$SIGN_IDENTITY" \
            --timestamp=none "$bundle"
    elif [ -n "$entitlements" ]; then
        codesign --force --sign "$SIGN_IDENTITY" \
            --entitlements "$entitlements" --timestamp=none "$bundle"
    else
        codesign --force --sign "$SIGN_IDENTITY" --timestamp=none "$bundle"
    fi
}

# Sign inside-out; --timestamp=none keeps signing local and offline.
# Widget: App Sandbox + outgoing network. Host: non-sandboxed so it can hand the
# local read key to the widget's own container (the widget never leaves its sandbox).
sign_bundle "$WIDGET" "$ROOT/Packaging/ZCodeUsageWidget.entitlements"
sign_bundle "$APP" ""
codesign --verify --strict --verbose=2 "$WIDGET"
codesign --verify --strict --verbose=2 "$APP"

if [ -e "$OUT" ] || [ -L "$OUT" ]; then
    echo "Refusing to overwrite existing app: $OUT" >&2
    exit 1
fi
mv "$APP" "$OUT"
echo "Packaged: $OUT"
