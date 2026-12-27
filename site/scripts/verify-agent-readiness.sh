#!/usr/bin/env bash
set -euo pipefail

# Benchmarks a URL against the IsItAgentReady scanner and prints the
# per-check results as a markdown report (GitHub-flavored): readiness
# level, one table of every check grouped by category, and what the
# next level requires. The report itself is agent-readiness/report.jq.
#
# Usage:
#   bash scripts/verify-agent-readiness.sh [URL]
# The default URL is the live product site.
#
# Set JSON_OUT=<path> to also save the raw scan JSON to that file (the
# site-agent-checks workflow uploads it as an artifact). When unset,
# the markdown report is the only output.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
URL="${1:-https://slingshot.andrewconnell.com/}"
JSON_OUT="${JSON_OUT:-}"

echo "## [IsItAgentReady](https://isitagentready.com/) scan: ${URL}"
echo

# jq builds the request body, so a URL holding a quote or backslash
# cannot break the JSON.
RESULT="$(jq -cn --arg url "${URL}" '{url: $url}' \
  | curl -sS -X POST https://isitagentready.com/api/scan \
      -H 'Content-Type: application/json' --data-binary @-)"

# Guard against a malformed response (the API occasionally returns
# bodies with unescaped control characters), so the report fails
# loudly rather than mid-pipe.
if ! jq empty >/dev/null 2>&1 <<< "${RESULT}"; then
  echo "> ⚠️ scanner returned a non-JSON / invalid response:"
  echo
  echo '```'
  head -20 <<< "${RESULT}"
  echo '```'
  exit 1
fi

if [ -n "${JSON_OUT}" ]; then
  jq . <<< "${RESULT}" > "${JSON_OUT}"
  echo "_Raw JSON saved to \`${JSON_OUT}\`._"
  echo
fi

jq -r -f "${HERE}/agent-readiness/report.jq" <<< "${RESULT}"
