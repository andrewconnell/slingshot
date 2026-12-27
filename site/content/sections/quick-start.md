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

1. On Cloudflare, create a D1 database, two KV namespaces and three API tokens: one for deploys, one for analytics and one for your own terminal. Create a sign-in app on GitHub or Microsoft.

1. Save these as GitHub secrets on your fork: the ids, the admin hostname, the allow-list of who may sign in, the deploy and analytics tokens, and the sign-in app's client id and secret. Then turn deploys on, and run the two deploy workflows.

1. In the Cloudflare dashboard, attach your admin hostname, such as `links.example.com`, and add a rate limiting rule for its public endpoints.

1. Connect your MCP client and add your shortlink domain. Attach the domain with the CLI, which uses the third token from your terminal. That token never goes into GitHub. Then create your first link.
