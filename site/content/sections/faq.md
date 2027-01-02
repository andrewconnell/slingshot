---
title: Frequently asked questions
navLabel: FAQ
---

## What does it cost to run Slingshot?

The code is free and open source under the MIT license. You pay Cloudflare for what it runs on. Slingshot assumes the [Workers Paid plan](https://developers.cloudflare.com/workers/platform/pricing/), because its hourly link health check needs more subrequests than the Free plan allows.

## Do I need an AI agent to manage my links?

No. An agent connected to the MCP server is the main way to manage links, but the admin Worker also has a REST API. The CLI can export your links as CSV, and apply the file again after you edit it and check a dry run.

## Can I use more than one short domain?

Yes. One install serves several shortlink domains, each with its own fallback. Their zones must be active in the Cloudflare account that runs the Workers.

## Can I move my links from short.io to Slingshot?

Yes. The CLI copies your links and click history, and lists what won't carry over. It then checks each redirect against short.io's before you move DNS. The [cutover runbook]({{repo}}/blob/main/packages/cli/README.md#cutover-runbook) has the steps.

## What does Slingshot record about the people who click a link?

It records the click without the IP address, the full user agent or the query string. The click history stays in your own Cloudflare account, and visits from known bots don't count as clicks.

## Who can sign in to my Slingshot?

Only the people on your allow-list. They sign in with GitHub or Microsoft, through an app that you create. Scripts use API tokens instead.
