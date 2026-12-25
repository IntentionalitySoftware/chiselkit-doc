#!/usr/bin/env bash
# P1, P2, P2b and P3b gates: typecheck, each gate in Node and Bun, workerd smoke (report only), then the P3 gate.
# Runs one test process at a time.
set -u
cd "$(dirname "$0")/.."
mkdir -p gate/out
status=0
echo "== typecheck (tsc --noEmit)"
node_modules/.bin/tsc -p . --noEmit && echo "typecheck ok" || status=1
echo
echo "== gate in Node"
node gate/run.ts --json=gate/out/node.json || status=1
echo
echo "== gate in Bun (D03 runs both runtimes from Node)"
node_modules/.bin/bun gate/run.ts --skip=D03 --json=gate/out/bun.json || status=1
echo
echo "== P2 gate in Node (needs scripts/fetch-validator.sh once)"
mkdir -p gate2/out
node gate2/run.ts --skip=R3 --json=gate2/out/node.json || status=1   # R3 superseded by p2 §8 (gate2/AMENDMENTS.md 2b-1)
echo
echo "== P2 gate in Bun (V, the validator, runs in Node)"
node_modules/.bin/bun gate2/run.ts --skip=V,R3 --json=gate2/out/bun.json || status=1
echo
echo "== P2b gate in Node"
mkdir -p gate2b/out
node gate2b/run.ts --json=gate2b/out/node.json || status=1
echo
echo "== P2b gate in Bun (V2, the validator, runs in Node)"
node_modules/.bin/bun gate2b/run.ts --skip=V2 --json=gate2b/out/bun.json || status=1
echo
echo "== P3b gate in Node (needs the validator; W runs local workerd)"
mkdir -p gate3b/out
node gate3b/run.ts --json=gate3b/out/node.json || status=1
echo
echo "== P3b gate in Bun (V, the validator, and W, the Worker, run in Node)"
node_modules/.bin/bun gate3b/run.ts --skip=V --json=gate3b/out/bun.json || status=1
echo
echo "== workerd smoke (check and report only; never fails the gate)"
if [ -f scripts/workerd-smoke.ts ]; then node scripts/workerd-smoke.ts || echo "workerd smoke: FAILED (report only)"; else echo "workerd smoke: not built"; fi
echo
echo "== P3 gate (local workerd; docs/contracts/p3.md §15)"
mkdir -p gate3/out
node gate3/run.ts --json=gate3/out/node.json || status=1
echo
[ $status -eq 0 ] && echo "GATE PASSED" || echo "GATE FAILED"
exit $status
