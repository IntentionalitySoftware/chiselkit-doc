#!/usr/bin/env bash
# P1 gate: typecheck, full gate in Node, gate in Bun, workerd smoke (report only).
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
echo "== workerd smoke (check and report only; never fails the gate)"
if [ -f scripts/workerd-smoke.ts ]; then node scripts/workerd-smoke.ts || echo "workerd smoke: FAILED (report only)"; else echo "workerd smoke: not built"; fi
echo
[ $status -eq 0 ] && echo "GATE PASSED" || echo "GATE FAILED"
exit $status
