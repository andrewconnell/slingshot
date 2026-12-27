# Renders an IsItAgentReady `/api/scan` result as GitHub-flavored
# markdown. Called by scripts/verify-agent-readiness.sh.
#
# Layout mirrors scripts/agent-docs/report.jq: a headline, a status
# tally that doubles as the dot legend, then ONE table of every check
# with the category cell on the first row of its group only.

def dot:
  if . == "pass" then "🟢"
  elif . == "fail" then "🔴"
  elif . == "neutral" then "⚪"
  else "❔" end;
def cell: (. // "") | tostring | gsub("\r?\n"; " ") | gsub("\\|"; "\\|");
def count($s; $status): $s | map(select(. == $status)) | length;

# Category keys, display names and order. A category the API adds later
# is appended with its raw key as the name, so a new group is never
# silently dropped.
{
  discoverability: "Discoverability",
  contentAccessibility: "Content",
  botAccessControl: "Bot Access Control",
  discovery: "API, Auth, MCP & Skill Discovery",
  commerce: "Commerce"
} as $labels

| [ .checks | to_entries[] as $group
    | $group.value | to_entries[]
    | { group: $group.key,
        key: .key,
        status: (.value.status // "n/a"),
        message: (.value.message | cell) } ] as $rows
| ((($labels | keys_unsorted) + ($rows | map(.group)))
   | reduce .[] as $g ([]; if any(.[]; . == $g) then . else . + [$g] end)) as $order
| ($rows | map(.status)) as $all

# Headline and the status tally, which doubles as the dot legend.
| [ "**Level \(.level) — \(.levelName)**"
      + (if .nextLevel then " · next: Level \(.nextLevel.target) — \(.nextLevel.name)" else "" end),
    "",
    "_\(count($all; "pass")) 🟢 pass · \(count($all; "fail")) 🔴 fail · "
      + "\(count($all; "neutral")) ⚪ neutral — \($all | length) checks_",
    "" ]

# One table for every check; the category cell (with its pass count
# under it) sits on the first row of its group only.
+ [ "### Checks", "", "| Category | Check | Details |", "| --- | --- | --- |" ]
+ [ $order[] as $g
    | [ $rows[] | select(.group == $g) ] as $groupRows
    | select($groupRows | length > 0)
    | ($groupRows | map(.status)) as $s
    | "**\($labels[$g] // $g)**<br>\(count($s; "pass"))/\($s | length) pass" as $categoryCell
    | $groupRows | to_entries[]
    | "| \(if .key == 0 then $categoryCell else "" end) | \(.value.status | dot) `\(.value.key)` | \(.value.message) |" ]
+ [ "" ]

# What the scanner says stands between this level and the next, with
# its spec links and the skill it publishes for each requirement.
+ ( (.nextLevel.requirements // []) as $reqs
    | if ($reqs | length) == 0 then []
      else [ "### To reach Level \(.nextLevel.target) — \(.nextLevel.name)", "",
             "| Check | Requirement | References |", "| --- | --- | --- |" ]
           + [ $reqs[]
               | ([ (.specUrls // [])[] | "[spec](\(.))" ]
                  + (if .skillUrl then [ "[skill](\(.skillUrl))" ] else [] end)) as $refs
               | "| `\(.check)` | \(.shortPrompt // .description | cell) | "
                 + (if ($refs | length) == 0 then "—" else ($refs | join(" · ")) end) + " |" ]
           + [ "" ] end )
| join("\n")
