#!/usr/bin/env bash
# Gives the Ubuntu 22.04 release build PipeWire 1.0.5 headers; the library it links stays 22.04's.
# The `libspa` crate (through xcap) reads structs out of the headers and needs 0.3.65; 22.04 has 0.3.48.
# The hashes are from Ubuntu 24.04's signed package index.
#
#   bash scripts/release/pipewire-headers.sh <empty target folder>
set -euo pipefail

target=${1:?usage: pipewire-headers.sh <target folder>}
pool=http://archive.ubuntu.com/ubuntu/pool/main/p/pipewire
version=1.0.5
system_lib=$(pkg-config --variable=libdir libpipewire-0.3)

mkdir -p "$target"
target=$(cd "$target" && pwd)

fetch() {
  local file="$1_${version}-1_amd64.deb"
  curl -fsSL --retry 3 -o "$target/$file" "$pool/$file"
  echo "$2  $target/$file" | sha256sum --check
  dpkg-deb --extract "$target/$file" "$target"
}
fetch libspa-0.2-dev 6c99d162e23e13cacf8bc3edc312c60545281078398e52e34dc5ebb4209649dc
fetch libpipewire-0.3-dev c0b34ed6a34391a94c0711966dbea9b6b5a98758d88813824c05d6662e0b60c9

# Only the include paths move. The package's own library link has no library behind it here.
pc="$target/usr/lib/x86_64-linux-gnu/pkgconfig"
sed -i -e "s|^includedir=.*|includedir=$target/usr/include|" -e "s|^libdir=.*|libdir=$system_lib|" \
  "$pc/libspa-0.2.pc" "$pc/libpipewire-0.3.pc"

export PKG_CONFIG_PATH="$pc${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
for flag in "-I$target/usr/include/pipewire-0.3" "-I$target/usr/include/spa-0.2"; do
  case " $(pkg-config --cflags libpipewire-0.3) " in
    *" $flag "*) ;;
    *) echo "::error::pkg-config does not point at the new headers ($flag)"; exit 1 ;;
  esac
done
if [ -n "${GITHUB_ENV:-}" ]; then echo "PKG_CONFIG_PATH=$PKG_CONFIG_PATH" >> "$GITHUB_ENV"; fi
echo "PipeWire $(pkg-config --modversion libpipewire-0.3) headers, library in $system_lib."
