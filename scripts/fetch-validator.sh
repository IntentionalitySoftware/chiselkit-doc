#!/usr/bin/env bash
# Fetches the independent Open XML SDK validator used by the P2 and P2b gates (test tool, not shipped):
# ooxml-validate v0.1.0 (MIT; Open XML SDK 3.5.1, .NET 10), the build Phase 0 used, for this machine.
# Each asset's SHA-256 is pinned from the release's .sha256 file.
set -euo pipefail
cd "$(dirname "$0")/.."
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) rid=osx-arm64; sum=82c474e7ef83cd361fcc41fc081a5669277eb8cb157a10716cf69d2ee1a7abf9 ;;
  Darwin-x86_64) rid=osx-x64; sum=221a12db728492d3d60700bf63bf35a8ed67387d976fdae6f9c59adc7e254f67 ;;
  Linux-x86_64) rid=linux-x64; sum=ffb42f65ea10326d32285c9e0d149d6d5c064b8744ec3784c780f50c02be39cb ;;
  Linux-aarch64|Linux-arm64) rid=linux-arm64; sum=48d2a6c50a87973f89973f05a9aa3bb0b0c1340ba16a7f404a023c165e8a1193 ;;
  *) echo "no pinned ooxml-validate build for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
mkdir -p gate2/tools && cd gate2/tools
curl -fsSL "https://github.com/clauseo-ai/ooxml-validate/releases/download/v0.1.0/ooxml-validate-$rid.tar.gz" -o ooxml-validate.tgz
if command -v sha256sum >/dev/null; then echo "$sum  ooxml-validate.tgz" | sha256sum -c -; else echo "$sum  ooxml-validate.tgz" | shasum -a 256 -c -; fi
rm -rf "ooxml-validate-$rid" && tar xzf ooxml-validate.tgz && rm ooxml-validate.tgz
echo "validator: gate2/tools/ooxml-validate-$rid/ooxml-validate"
