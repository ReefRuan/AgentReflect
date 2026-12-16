#!/bin/sh
set -eu
cd "${AR_ASSET_DIR:-$(dirname "$0")}"
umask 077
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) target=macos-arm64; entry=启动.command; sha() { shasum -a 256 "$1"; };;
  Linux-aarch64) target=linux-arm64; entry=start.sh; sha() { sha256sum "$1"; };;
  *) echo 'Supported: macOS ARM64, Linux ARM64' >&2; exit 1;;
esac
pin="versions/$target.pin"
if [ ! -f "$pin" ] && [ -n "${AR_ASSET_DIR:-}" ]; then pin="$target.pin"; fi
if [ ! -f "$pin" ]; then
  echo "No $target.pin for this revision. Use a verified ZIP or build from source." >&2
  exit 1
fi
read -r tag hash < "$pin"
printf '%s %s\n' "$tag" "$hash" | grep -Eq '^v[0-9][A-Za-z0-9.-]* [a-f0-9]{64}$' || exit 1
cache=".runtime-$hash"
if [ ! -f "$cache/Agent Reflect/$entry" ]; then
  tmp=$(mktemp -d .tmp-XXXXXXXX)
  trap 'rm -rf "$tmp"' EXIT
  name="AgentReflect-$target.zip"
  for tool in gh unzip; do
    command -v "$tool" >/dev/null || { echo "Missing $tool for first download" >&2; exit 1; }
  done
  gh release download "$tag" -R "${AR_ASSET_REPO:-ReefRuan/AgentReflect}" -p "$name" -D "$tmp"
  actual=$(sha "$tmp/$name")
  [ "${actual%% *}" = "$hash" ] || { echo 'SHA256 mismatch' >&2; exit 1; }
  unzip -q "$tmp/$name" -d "$tmp/tree"
  test -f "$tmp/tree/Agent Reflect/$entry"
  test -x "$tmp/tree/Agent Reflect/ark"
  mv "$tmp/tree" "$cache"
  rm -rf "$tmp"
  trap - EXIT
fi
exec sh "$cache/Agent Reflect/$entry" "$@"
