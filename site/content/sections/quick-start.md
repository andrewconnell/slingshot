---
title: Set it up
navLabel: Set it up
intro: You need a GitHub account and a Cloudflare account with your domain on it. Slingshot assumes the [Workers Paid plan](https://developers.cloudflare.com/workers/platform/pricing/), because its hourly link health check needs more subrequests than the Free plan allows.
docsLink:
  label: Read the full setup guide
  href: "{{repo}}/blob/main/docs/setup.md"
paths:
  agent: Give it to your agent
  manual: Do it yourself
---

1. Fork the repo at its latest release and turn on GitHub Actions. You need Git, the GitHub CLI and Node.js on your computer.

1. Create a D1 database, two KV namespaces and three API tokens on Cloudflare, and a sign-in app on GitHub or Microsoft.

1. Save the ids, tokens and client secret as GitHub secrets on your fork, then run the two deploy workflows.

1. In the Cloudflare dashboard, attach your admin hostname, such as `links.example.com`, and add a rate limiting rule for its public endpoints.

1. Connect your MCP client, add your shortlink domain, attach it with the CLI and create your first link.
