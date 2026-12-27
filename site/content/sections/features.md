---
title: What you get
navLabel: Features
---

## Managed through MCP {icon=bot}

Your agent creates, edits and searches links with the tools of the built-in MCP server. It can also report clicks, links whose destination has a problem, and paths that came back as not found.

## Your account, your data {icon=lock}

The Workers, the database and the click history live in your own Cloudflare account. The code is open source under the MIT license, and you can export your links as CSV.

## Many domains, exact slugs {icon=layers}

One install serves more than one shortlink domain, each with its own fallback. Slugs are case-sensitive and never changed, so `/Launch` and `/launch` are two different links.

## A dry run before bulk changes {icon=shield}

Every bulk change starts as a plan that shows each link before and after. No link changes until that plan is confirmed, and a link that someone edited in the meantime is left alone.

## Found from the domain alone {icon=radar}

An agent that knows only one of your shortlink domains can find the MCP server and the REST API, through `/.well-known` documents and the DNS records the CLI creates.

## Import from short.io {icon=download}

The CLI lists what won't carry over, copies your links and click history, then checks each redirect against short.io's before you move DNS. The [cutover runbook]({{repo}}/blob/main/packages/cli/README.md#cutover-runbook) has the steps.
