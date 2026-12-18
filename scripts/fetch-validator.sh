#!/usr/bin/env bash
# Fetches the independent Open XML SDK validator used by the P2 gate (test tool, not shipped):
# ooxml-validate v0.1.0 (MIT; Open XML SDK 3.5.1, .NET 10), the same build Phase 0 used.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p gate2/tools && cd gate2/tools
curl -fsSL https://github.com/clauseo-ai/ooxml-validate/releases/download/v0.1.0/ooxml-validate-osx-arm64.tar.gz -o ooxml-validate.tgz
echo "82c474e7ef83cd361fcc41fc081a5669277eb8cb157a10716cf69d2ee1a7abf9  ooxml-validate.tgz" | shasum -a 256 -c -
tar xzf ooxml-validate.tgz && rm ooxml-validate.tgz
echo "validator: gate2/tools/ooxml-validate-osx-arm64/ooxml-validate"
