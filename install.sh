#!/bin/sh
set -eu

install_from_github() {
  umask 077
  export LC_ALL=C
  case "$(uname -s)" in
    Darwin) checksum=shasum ;;
    Linux) checksum=sha256sum ;;
    *) echo "RightHand supports macOS and Linux." >&2; exit 1 ;;
  esac
  for tool in curl unzip tar "$checksum"; do
    if ! command -v "$tool" >/dev/null; then
      echo "Install $tool and run this command again." >&2
      exit 1
    fi
  done

  mkdir -p "$HOME/.local/righthand"
  root=$(cd -P "$HOME/.local/righthand" && pwd -P)
  extension="$root/extension"
  if [ -L "$extension" ] || { [ -e "$extension" ] && [ ! -f "$extension/.righthand" ]; }; then
    echo "Cannot replace an unknown installation at $extension." >&2
    exit 1
  fi
  work="$root/.install-extension"
  if ! mkdir "$work"; then
    echo "Cannot start another RightHand installation in $work." >&2
    exit 1
  fi
  replacing=false
  cleanup() {
    if [ "$replacing" = true ]; then
      if [ ! -d "$work/new" ] && [ -d "$extension" ]; then mv "$extension" "$work/failed"; fi
      if [ -d "$work/previous" ]; then mv "$work/previous" "$extension"; fi
    fi
    rm -rf "$work"
  }
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM

  releases=https://github.com/grigory51/RightHand/releases
  echo "Downloading RightHand…"
  curl --proto '=https' -fLsS "$releases/latest/download/RightHand.zip" -o "$work/RightHand.zip"
  unzip -q "$work/RightHand.zip" -d "$work/new"
  manifest="$work/new/manifest.json"
  version=$(sed -nE 's/^ *"version": *"([0-9]+\.[0-9]+\.[0-9]+)",?$/\1/p' "$manifest")
  if [ -z "$version" ] || ! grep -q '"name": "RightHand"' "$manifest" || grep -q '"key" *:' "$manifest"; then
    echo "Expected the unpacked RightHand extension from GitHub Releases." >&2
    exit 1
  fi
  # Pin the host to the ZIP even if a new release appears during installation.
  curl --proto '=https' -fLsS "$releases/download/v$version/install.sh" -o "$work/host.sh"
  test -s "$work/host.sh"
  touch "$work/new/.righthand"

  # Chromium derives the ID of an unpacked, keyless extension from its absolute path.
  if [ "$checksum" = shasum ]; then
    hash=$(printf '%s' "$extension" | shasum -a 256)
  else
    hash=$(printf '%s' "$extension" | sha256sum)
  fi
  id=$(printf '%.32s' "$hash" | tr '0123456789abcdef' 'abcdefghijklmnop')
  echo "Installing RightHand $version and its local host…"
  replacing=true
  if [ -d "$extension" ]; then mv "$extension" "$work/previous"; fi
  mv "$work/new" "$extension"
  # A signal to the parent can arrive after the host has committed its registration.
  # Use the child status to decide whether both installations should be kept.
  trap ':' HUP INT TERM
  sh "$work/host.sh" "$id" >/dev/null
  replacing=false
  trap 'exit 1' HUP INT TERM

  echo "Installed RightHand $version for Chrome and Yandex Browser."
  echo "Open chrome://extensions or browser://extensions."
  echo "Enable Developer mode, click Load unpacked and select:"
  printf '  %s\n' "$extension"
  echo "Paste this path with Cmd+Shift+G on macOS or Ctrl+L on Linux."
  echo "Already loaded this folder? Click Reload on RightHand instead."
}

install_from_github
