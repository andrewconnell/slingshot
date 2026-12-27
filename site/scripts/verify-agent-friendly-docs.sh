#!/usr/bin/env bash
set -euo pipefail

# Benchmarks a site against the afdocs CLI (https://afdocs.dev), the
# Agent-Friendly Documentation Spec, and prints a markdown report
# (GitHub-flavored): overall grade, one table of every check linked to
# its section of the spec, per-section scores, the failing pages per
# check, and afdocs' own fix suggestions. The report itself is
# agent-docs/report.jq.
#
# Usage:
#   bash scripts/verify-agent-friendly-docs.sh [URL] [afdocs flags...]
# The default URL is the live product site.
#
# The page list is every URL in the target's sitemap.xml, tagged by
# section (agent-docs/build-pages.mts). Anything after the URL is
# passed straight through to `afdocs check`. Passing --sampling or
# --urls opts out of the page list and lets afdocs choose pages, e.g.
# to score one page:
#   ... <url>/some/page/ --sampling none
#
# Set OUT_DIR=<dir> to also keep the raw scan JSON
# (agent-friendly-docs-report.json), the uncapped failing-pages list
# (afdocs-failing-pages.md) and the page list used (afdocs-pages.yml);
# the site-agent-checks workflow uploads that directory as an artifact.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT_DOCS_DIR="${HERE}/agent-docs"
# Pinned: report.jq reads afdocs' JSON shape (scoring.tagScores in
# particular), so an upgrade is a deliberate, tested change.
AFDOCS="afdocs@0.21.0"

URL="https://slingshot.andrewconnell.com/"
if [ $# -gt 0 ] && [[ "$1" != --* ]]; then
  URL="$1"
  shift
fi
AFDOCS_ARGS=("$@")

# When the caller names --sampling or --urls, afdocs picks the pages
# and the report calls it a custom run. A loop rather than
# `printf | grep -q`: grep -q exits on the first match, which leaves
# printf writing into a closed pipe ("broken pipe").
CALLER_CHOSE_PAGES=0
for arg in ${AFDOCS_ARGS[@]+"${AFDOCS_ARGS[@]}"}; do
  case "${arg}" in
    --sampling|--sampling=*|--urls|--urls=*) CALLER_CHOSE_PAGES=1; break ;;
  esac
done

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT
OUT_DIR="${OUT_DIR:-}"
if [ -n "${OUT_DIR}" ]; then mkdir -p "${OUT_DIR}"; fi
KEEP_DIR="${OUT_DIR:-${WORK_DIR}}"
ERR_LOG="${WORK_DIR}/stderr.log"

echo "## [afdocs](https://afdocs.dev/) scan: ${URL}"
echo

if [ "${CALLER_CHOSE_PAGES}" -eq 1 ]; then
  REPORT_MODE="custom"
  TARGET=("${URL}")
else
  REPORT_MODE="sitemap"
  CONFIG="${KEEP_DIR}/afdocs-pages.yml"
  if ! node "${AGENT_DOCS_DIR}/build-pages.mts" --url "${URL}" \
      --out "${CONFIG}" 2>"${ERR_LOG}"; then
    echo "> ⚠️ Could not build the page list from ${URL%/}/sitemap.xml:"
    echo
    echo '```'
    cat "${ERR_LOG}"
    echo '```'
    exit 1
  fi
  TARGET=(--config "${CONFIG}")
fi

# afdocs exits non-zero whenever a check fails, which is a finding to
# report rather than a broken run, so its exit code is ignored here and
# the JSON guard below decides success.
RESULT="$(npx --yes "${AFDOCS}" check "${TARGET[@]}" \
  --format json --score ${AFDOCS_ARGS[@]+"${AFDOCS_ARGS[@]}"} 2>"${ERR_LOG}" || true)"

if ! jq empty >/dev/null 2>&1 <<< "${RESULT}"; then
  echo "> ⚠️ afdocs returned a non-JSON / invalid response:"
  echo
  echo '```'
  head -20 <<< "${RESULT}"
  head -20 "${ERR_LOG}"
  echo '```'
  exit 1
fi

if [ -n "${OUT_DIR}" ]; then
  jq . <<< "${RESULT}" > "${OUT_DIR}/agent-friendly-docs-report.json"
  jq -r --arg url "${URL}" --arg mode "${REPORT_MODE}" \
    --argjson cap null --arg output failing-pages \
    -f "${AGENT_DOCS_DIR}/report.jq" <<< "${RESULT}" > "${OUT_DIR}/afdocs-failing-pages.md"
fi

jq -r --arg url "${URL}" --arg mode "${REPORT_MODE}" \
  --argjson cap 50 --arg output summary \
  -f "${AGENT_DOCS_DIR}/report.jq" <<< "${RESULT}"
