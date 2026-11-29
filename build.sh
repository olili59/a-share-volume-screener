#!/bin/sh
set -eu

mkdir -p dist
cp server.js screener.js feishu.js store.js feishuStore.js githubStore.js chartImage.js backfill.js package.json run.sh dist/
cp -R public dist/public
chmod 755 dist/run.sh
