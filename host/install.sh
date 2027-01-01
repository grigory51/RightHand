#!/bin/sh
set -eu

install_righthand() {
  umask 077
  export LC_ALL=C
  root="$HOME/.local/righthand"
  host="$root/host"
  id=${1-}
  if [ "$id" = --update ]; then
    if [ ! -x "$host/righthand" ] || [ ! -f "$host/register.mjs" ]; then
      echo "Install RightHand first using the command in the extension panel." >&2
      exit 1
    fi
  else
    case "$id" in
      *[!a-p]*) echo "Invalid RightHand extension ID." >&2; exit 1 ;;
    esac
    if [ "${#id}" -ne 32 ]; then
      echo "Copy the full command from the RightHand panel." >&2
      exit 1
    fi
  fi
  if [ -L "$host" ] || { [ -e "$host" ] && [ ! -f "$host/register.mjs" ]; }; then
    echo "Cannot replace an unknown installation at $host." >&2
    exit 1
  fi

  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) echo "RightHand supports macOS and Linux." >&2; exit 1 ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) echo "RightHand requires an ARM64 or x86-64 processor." >&2; exit 1 ;;
  esac

  release='@RELEASE@'
  file="RightHand-host-$os-$arch.tar.gz"
  expected=$(awk -v file="$file" '$2 == file { print $1 }' <<'CHECKSUMS'
@SHA256@
CHECKSUMS
  )
  if [ "${#expected}" -ne 64 ]; then
    echo "No verified RightHand host for $os-$arch." >&2
    exit 1
  fi

  mkdir -p "$root"
  work="$root/.install"
  if ! mkdir "$work"; then
    echo "Cannot start another RightHand installation in $work." >&2
    exit 1
  fi
  replacing=false
  cleanup() {
    if [ "$replacing" = true ]; then
      if [ ! -d "$work/new" ] && [ -d "$host" ]; then mv "$host" "$work/failed"; fi
      if [ -d "$work/previous" ]; then mv "$work/previous" "$host"; fi
    fi
    rm -rf "$work"
  }
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  echo "Installing RightHand Host for $os-$arch…"
  curl --proto '=@PROTOCOL@' -fSL --progress-bar "$release/$file" -o "$work/$file"
  if [ "$os" = darwin ]; then
    digest=$(shasum -a 256 < "$work/$file")
  else
    digest=$(sha256sum < "$work/$file")
  fi
  if [ "${digest%% *}" != "$expected" ]; then
    echo "RightHand download failed verification. Please try again." >&2
    exit 1
  fi

  mkdir "$work/new"
  tar -xzf "$work/$file" -C "$work/new"
  (cd "$work/new" && ./node -e "require('node-pty')")
  if [ "$id" = --update ]; then
    cp -p "$host/righthand" "$work/new/righthand"
  fi
  replacing=true
  if [ -d "$host" ]; then mv "$host" "$work/previous"; fi
  mv "$work/new" "$host"
  if [ "$id" = --update ]; then
    echo "RightHand Host updated. Return to the browser panel. New sessions will use the update."
  else
    "$host/node" "$host/register.mjs" "$id"
  fi
  replacing=false
}

install_righthand "$@"
