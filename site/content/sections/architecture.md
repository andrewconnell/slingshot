---
title: Two Workers, split by job
navLabel: Architecture
intro: "The redirect Worker serves your shortlink domains and nothing else, with no sign-in code and no framework, which keeps it small and its cold start short. The admin Worker runs on its own hostname and does the rest: the MCP server, the REST API, sign-in and the scheduled jobs."
diagram: architecture
diagramAlt: "Agents, the CLI and scripts call the admin Worker, which serves MCP, the REST API, OAuth sign-in and crons, and writes links to KV and D1. The redirect Worker reads links from KV, and from D1 on a miss, redirects visitors and records clicks in Analytics Engine. A nightly roll-up takes the clicks from Analytics Engine through the admin Worker into D1. The redirect Worker has no sign-in code."
---
