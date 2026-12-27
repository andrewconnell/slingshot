---
title: How a redirect works
navLabel: How it works
---

## A visitor opens a link

The redirect Worker answers on your shortlink domain, such as `go.example.com`.

## It looks up the slug

It reads KV first, and reads D1 when KV does not have the link.

## It redirects

It answers with the redirect and records the click in Analytics Engine.
