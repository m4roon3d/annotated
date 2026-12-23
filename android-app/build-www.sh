#!/usr/bin/env bash
# Copies the web app into www/, the folder Capacitor bundles into the APK.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf www && mkdir www
cp ../index.html ../manifest.webmanifest ../sw.js www/
cp -r ../assets www/
echo "www/ ready: $(ls www | tr '\n' ' ')"
