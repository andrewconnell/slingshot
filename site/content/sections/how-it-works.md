---
title: How a redirect works
navLabel: How it works
diagram: redirect
diagramAlt: "A visitor opens go.example.com/launch and the redirect Worker looks for the link in KV. If KV has it, the Worker redirects to the destination. If not, the Worker reads D1: a link found there is copied to KV in the background, and the Worker redirects. If D1 does not have it either, the Worker answers with the domain's fallback or a 404. Clicks and not-found requests are both recorded in Analytics Engine."
---

## A visitor opens a link

The redirect Worker answers on your shortlink domain, such as `go.example.com`.

## It looks up the slug

It reads KV first, and reads D1 when KV does not have the link.

## It redirects

It answers with the redirect and records the click in Analytics Engine.
