#!/bin/sh
# Build the helper FAP with ufbt and bundle it with the web app (web/helper/fwr_helper.fap),
# from where the web app installs or updates it on the Flipper.
#   helper-fap/build.sh            (set UFBT=/path/to/ufbt if it is not on PATH)
set -e
cd "$(dirname "$0")"
"${UFBT:-ufbt}" "$@"
mkdir -p ../web/helper
cp dist/fwr_helper.fap ../web/helper/fwr_helper.fap
echo "bundled: web/helper/fwr_helper.fap"
