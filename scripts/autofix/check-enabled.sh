#!/usr/bin/env bash
set -euo pipefail
test "$ORIGIN" = 'https://watheqai.app'
test -n "$PROBE"
curl --fail --silent --show-error --max-time 15 \
  --header "x-watheq-autofix-probe: $PROBE" "$ORIGIN/.netlify/functions/autofix-alert"
