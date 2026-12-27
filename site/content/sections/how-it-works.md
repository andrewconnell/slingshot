---
title: How a redirect works
navLabel: How it works
diagram: redirect
diagramAlt: "A visitor opens go.example.com/launch and the redirect Worker looks for the link in KV. If KV has it, the Worker redirects to the destination. If not, the Worker reads D1: a link found there is copied to KV in the background, and the Worker redirects. If D1 does not have it either, the Worker answers with the domain's fallback or a 404. Clicks and not-found requests are both recorded in Analytics Engine."
---

## A visitor opens a link

Your shortlink domain, such as `go.example.com`, is attached to the redirect Worker, so the request goes straight to it.

## It looks up the slug

KV answers first. When KV doesn't have the link, the Worker reads it from D1, the source of truth, and copies it to KV for the next visitor.

## It redirects

The visitor goes to the destination, with the link's UTM parameters added. A slug that doesn't exist gets the fallback you set for the domain, or a plain 404.

## It records the click

Analytics Engine gets the click, without the IP address, the full user agent or the query string. A nightly job counts each finished UTC day into D1, and visits from known bots don't count as clicks.
