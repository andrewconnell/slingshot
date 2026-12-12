# @andrewconnell/slingshot-redirect

The `slingshot-redirect` Worker serves the shortlink domains: it looks up each slug in KV, falls back to D1 on a miss, redirects, and records the click to Analytics Engine. It contains no auth code. For now every request answers `501 Not Implemented`.
