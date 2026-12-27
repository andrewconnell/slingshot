---
title: Two Workers, split by job
navLabel: Architecture
intro: Shortlinks get their own small Worker, so the public redirect path carries no sign-in, MCP or API code. Everything you manage runs in a second, admin Worker.
diagram: architecture
diagramAlt: "Agents, the CLI and scripts call the admin Worker, which serves MCP, the REST API, OAuth sign-in and crons, and writes links to KV and D1. The redirect Worker reads links from KV, and from D1 on a miss, redirects visitors and records clicks in Analytics Engine. A nightly roll-up takes the clicks from Analytics Engine through the admin Worker into D1. The redirect Worker has no sign-in code."
---
