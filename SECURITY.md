# Security policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub's private vulnerability reporting: open the repository's Security tab, choose **Report a vulnerability**, and describe the issue. Do not open a public issue or pull request for a vulnerability.

Include what you found, the version or commit, steps to reproduce, and the impact you see. Expect an acknowledgment within a few days. Fixes ship as a normal release, and the advisory credits the reporter unless you ask otherwise.

## Scope

Slingshot is operated on the operator's own Cloudflare account. Reports about the code in this repository are in scope: the redirect Worker, the admin Worker (REST API, MCP server, OAuth), the CLI and the CI workflows. Reports about a specific deployed instance's configuration belong with that instance's operator.

Never include real tokens, Cloudflare account identifiers, or other instance secrets in a report.
