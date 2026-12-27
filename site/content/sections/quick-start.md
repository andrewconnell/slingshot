---
title: Quick start
intro: You need a Cloudflare account with your domain on it, a GitHub account, Git, the GitHub CLI and Node.js.
docsLink:
  label: Read the full setup guide
  href: "{{repo}}/blob/main/docs/setup.md"
paths:
  agent: Give it to your agent
  manual: Do it yourself
---

1. Check the tools and the GitHub sign-in.

    ```bash
    node --version
    npm --version
    gh auth status
    ```

1. Follow the [setup guide]({{repo}}/blob/main/docs/setup.md) to fork the repo, create the Cloudflare resources and the sign-in app, set the secrets and deploy.

1. Connect your MCP client, add your shortlink domain and create your first link.
