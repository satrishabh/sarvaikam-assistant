#!/usr/bin/env bash
# Prepare webapp/ for publishing: stamp local script URLs with the commit (cache-busting) and drop test files.
# Used by both the GitHub Pages deploy and the ai.sarvaikam.com image.
set -euo pipefail
V="${1:?commit sha}"; V="${V::8}"
sed -i -E "s#\"(\./[A-Za-z0-9_./-]+\.m?js)\"#\"\1?v=$V\"#g" webapp/*.html webapp/*.js
rm -f webapp/*.test.mjs webapp/vendor/sqlite/node.mjs
grep -ho "\./[A-Za-z0-9_./-]*\.m\?js?v=$V" webapp/*.html webapp/*.js | sort | uniq -c | tail -3
