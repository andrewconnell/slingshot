# Renders an afdocs `check --format json --score` result as GitHub-
# flavored markdown. Called by scripts/verify-agent-friendly-docs.sh.
#
# Arguments:
#   --arg url <origin>        the scanned origin; page paths are shown
#                             relative to it
#   --arg mode sitemap|custom
#                             selects the scope note; `sitemap` is the
#                             page list built from sitemap.xml, `custom`
#                             a run where the caller chose pages
#   --argjson cap <n|null>    max failing pages listed per check; null
#                             lists every page
#   --arg output summary|failing-pages
#                             `summary` is the job-summary report;
#                             `failing-pages` is the uncapped artifact
#
# Per-page statuses come from `scoring.tagScores`, not from each
# check's raw `details.pageResults`: afdocs normalizes every check's
# page status there (some checks store an HTTP code or nothing in
# `pageResults[].status`). `pageResults` is only read for the metric
# shown next to a failing page.

def spec_base: "https://agentdocsspec.com/spec/web/";
def category_url($c): spec_base + $c + "/";
def check_url($c; $id): spec_base + $c + "/#" + $id;
def check_link($c; $id): "[\($id)](\(check_url($c; $id)))";

def dot:
  if . == "pass" then "🟢"
  elif . == "warn" then "🟡"
  elif . == "fail" then "🔴"
  elif . == "skip" then "⚪"
  elif . == "error" then "⚫"
  else "❔" end;
def sev:
  if . == "critical" then "🔴"
  elif . == "warning" then "🟡"
  elif . == "info" then "ℹ️"
  else "•" end;
# Higher is worse; used to pick a check's worst page status.
def rank: {"pass": 0, "skip": 0, "warn": 1, "fail": 2, "error": 3}[.] // 0;
def bad: . == "warn" or . == "fail" or . == "error";
def cell: (. // "") | tostring | gsub("\r?\n"; " ") | gsub("\\|"; "\\|");
def grade_score($grade; $score): "\($grade) - \($score)%";
def plural($n; $word): "\($n) \($word)\(if $n == 1 then "" else "s" end)";
# "56 pages", plus "(55 🔴 fail · 1 🟡 warn)" when the pages mix
# statuses, so the count reconciles with the check's own message.
def page_count:
  (.pages | length) as $n
  | [ .pages | group_by(.status) | sort_by(-(.[0].status | rank))[]
      | "\(length) \(.[0].status | dot) \(.[0].status)" ] as $parts
  | plural($n; "page") + (if ($parts | length) > 1 then " (\($parts | join(" · ")))" else "" end);
def rel($origin):
  (if startswith($origin) then .[($origin | length):] else . end)
  | if . == "" then "/" else . end;

# The number worth seeing next to a failing page, where afdocs has one.
def metric($id):
  if $id == "markdown-content-parity" and .missingPercent != null then "\(.missingPercent)% missing"
  elif $id == "page-size-markdown" and .characters != null then "\(.characters) chars"
  elif $id == "page-size-html" and .convertedCharacters != null then "\(.convertedCharacters) chars converted"
  elif $id == "content-start-position" and .contentStartPercent != null then "content starts at \(.contentStartPercent)%"
  else null end;

($url | sub("/+$"; "")) as $origin
| .scoring as $scoring
| .results as $results
| ($scoring.tagScores // {}) as $tags
# checkId -> url -> pageResult, for metric lookup.
| (reduce $results[] as $r ({};
    .[$r.id] = ([($r.details.pageResults // [])[] | select(.url | type == "string") | {key: .url, value: .}] | from_entries)))
  as $pageDetails

# Category ids, display names and order are afdocs' own (its
# dist/constants.js). A category it adds later is appended with its raw
# id as the name, so a new group is never dropped.
| [
    "content-discoverability", "markdown-availability", "page-size",
    "content-structure", "url-stability", "observability", "authentication"
  ] as $categoryOrder
| {
    "content-discoverability": "Content Discoverability",
    "markdown-availability": "Markdown Availability",
    "page-size": "Page Size and Truncation Risk",
    "content-structure": "Content Structure",
    "url-stability": "URL Stability and Redirects",
    "observability": "Observability and Content Health",
    "authentication": "Authentication and Access"
  } as $labels
| ($categoryOrder + [$results[].category]
   | reduce .[] as $c ([]; if any(.[]; . == $c) then . else . + [$c] end)) as $categories

# Every warn/fail/error page, one entry per check, worst check first.
| ([ $tags | to_entries[] | .key as $tag | .value.checks[]
     | .checkId as $id | .category as $c
     | .pages[] | select(.status | bad)
     | {id: $id, category: $c, tag: $tag, url, status} ]
   | group_by(.id)
   | map({ id: .[0].id, category: .[0].category,
           status: ([.[].status] | sort_by(rank) | last), pages: . })
   | sort_by(-(.status | rank), -(.pages | length), .id)) as $failing

| def page_line:
    . as $p
    | ((($pageDetails[$p.id] // {})[$p.url] // {}) | metric($p.id)) as $m
    | "- \($p.status | dot) \($p.url | rel($origin))" + (if $m then " — \($m)" else "" end);

  # Pages grouped by section, biggest section first; at most $cap pages
  # across all groups when $cap is a number.
  def page_groups:
    (.pages | group_by(.tag) | sort_by(-length, .[0].tag)) as $groups
    | [ foreach $groups[] as $g ({off: 0, start: 0};
          {start: .off, off: (.off + ($g | length))};
          {start, g: $g}) ]
    | .[]
    | select($cap == null or .start < $cap)
    | .start as $s
    | (.g | sort_by(.url)) as $sorted
    | "**\($sorted[0].tag) (\($sorted | length))**", "",
      ($sorted[: (if $cap == null then ($sorted | length) else ([$cap - $s, ($sorted | length)] | min) end)][] | page_line),
      "";

  if $output == "failing-pages" then
    [ "# Failing pages", "",
      "Scan of \($url), \(.timestamp // "unknown time"). Every page with a warn, fail or error status, grouped by section.", "" ]
    + ( if ($failing | length) == 0 then [ "_No page-level warnings or failures._", "" ]
        else [ $failing[]
               | "## \(.status | dot) \(check_link(.category; .id)) — \(page_count)", "",
                 page_groups ] end )
    | join("\n")
  else
    # Headline and the status tally, which doubles as the dot legend.
    [ (if $scoring then "**\(grade_score($scoring.grade; $scoring.overall))**" else "**Score unavailable**" end),
      "",
      "_\(.summary.pass) 🟢 pass · \(.summary.warn) 🟡 warn · \(.summary.fail) 🔴 fail · "
        + "\(.summary.skip) ⚪ skip · \(.summary.error) ⚫ error — \(.summary.total) checks_",
      "",
      ( if $mode == "sitemap" then
          "> **Sitemap pages:** \(plural(.testedPages; "page")) across \(plural($tags | length; "section")), "
          + "from sitemap.xml (an evenly spaced stride when it lists more than 50)."
        else
          "> **Custom run:** \(plural(.testedPages; "page")) scored using `\(.samplingStrategy)` sampling."
        end ),
      "" ]

    # One table for every check; the category cell (linked, grade under
    # it) sits on the first row of its group only.
    + [ "### Checks", "", "| Category | Check | Details |", "| --- | --- | --- |" ]
    + [ $categories[] as $c
        | [ $results[] | select(.category == $c) ] as $rows
        | select($rows | length > 0)
        | ($scoring.categoryScores[$c] // null) as $cs
        | ("[\($labels[$c] // $c)](\(category_url($c)))"
            + (if $cs then "<br>\(grade_score($cs.grade; $cs.score))" else "" end)) as $categoryCell
        | $rows | to_entries[]
        | "| \(if .key == 0 then $categoryCell else "" end) | \(.value.status | dot) \(check_link($c; .value.id)) | \(.value.message | cell) |" ]
    + [ "" ]

    # Per-section scores, worst section first.
    + ( if ($tags | length) == 0 then []
        else [ "### Sections", "", "| Section | Grade | Pages | Not passing |", "| --- | --- | ---: | --- |" ]
             + [ $tags | to_entries | sort_by(.value.score, .key)[]
                 | .key as $tag | .value as $t
                 | [ $t.checks[] | select(any(.pages[]; .status | bad))
                     | {id: .checkId, category, status: ([.pages[].status] | sort_by(rank) | last)} ]
                 | sort_by(-(.status | rank), .id) as $notPassing
                 | "| \($tag) | \(grade_score($t.grade; $t.score)) | \($t.pageCount) | "
                   + (if ($notPassing | length) == 0 then "—"
                      else ($notPassing | map("\(.status | dot) \(check_link(.category; .id))") | join("<br>")) end)
                   + " |" ]
             + [ "" ] end )

    # Failing pages, one collapsed block per check.
    + [ "### Failing pages", "" ]
    + ( if ($tags | length) == 0 then
          [ "_Per-page detail needs a tagged page list; run without `--sampling` / `--urls`._", "" ]
        elif ($failing | length) == 0 then
          [ "_No page-level warnings or failures._", "" ]
        else [ "_Dots here and under **Sections** are afdocs' per-page status, which can be stricter than a check's overall result: a check that fails on a few pages can be 🟡 above while those pages are 🔴._", "" ]
             + [ $failing[]
               | (.pages | length) as $n
               | "<details><summary>\(.status | dot) \(.id) — \(page_count)</summary>", "",
                 page_groups,
                 (if $cap != null and $n > $cap
                  then "_…\($n - $cap) more in the `afdocs-failing-pages.md` artifact_", "" else empty end),
                 "</details>", "" ] end )

    # System-level diagnostics: findings that span checks.
    + ( if ($scoring.diagnostics // []) | length > 0
        then [ "### Diagnostics", "" ]
             + [ $scoring.diagnostics[]
                 | "- \(.severity | sev) **\(.id)** — \(.message | cell)"
                   + (if .resolution then "<br>↳ _\(.resolution | cell)_" else "" end) ]
             + [ "" ]
        else [] end )

    # afdocs ships a fix for every check that did not pass.
    + ( [ $results[] | select(.status | bad)
          | select($scoring.resolutions[.id] != null)
          | "- \(check_link(.category; .id)) — \($scoring.resolutions[.id] | cell)" ] as $fixes
        | if ($fixes | length) > 0 then [ "### Suggested fixes", "" ] + $fixes + [ "" ] else [] end )

    + [ "### Digging deeper", "",
        "| Goal | Command |",
        "| --- | --- |",
        "| Score one page only | `npm --prefix site run verify:agent-docs -- \($origin)<path> --sampling none` |",
        "| Fix suggestions in the terminal | `npx afdocs check \($origin) --format scorecard --fixes` |",
        "" ]
    | join("\n")
  end
