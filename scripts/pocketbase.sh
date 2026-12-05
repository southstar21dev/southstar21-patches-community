#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Fetches the pinned PocketBase for this Mac or Linux machine into .bin/, checked against the
# release's checksums, for running the server and the tests locally.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^ARG PB_VERSION=//p' Dockerfile)
case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) echo "unsupported OS" >&2; exit 1 ;; esac
case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64) arch=amd64 ;; *) echo "unsupported CPU" >&2; exit 1 ;; esac
if [[ -x .bin/pocketbase ]] && .bin/pocketbase --version | grep -q " $version$"; then exit 0; fi
base="https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v$version"
zip="pocketbase_${version}_${os}_${arch}.zip"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/$zip" "$base/$zip"
curl -fsSL -o "$tmp/checksums.txt" "$base/checksums.txt"
(cd "$tmp" && grep " $zip\$" checksums.txt | shasum -a 256 -c - >/dev/null)
mkdir -p .bin
unzip -q -o "$tmp/$zip" pocketbase -d .bin
echo "PocketBase $version in .bin/pocketbase"
