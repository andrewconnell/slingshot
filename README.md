# Slingshot

[![@andrewconnell/slingshot-cli on npm](https://img.shields.io/npm/v/@andrewconnell/slingshot-cli?logo=npm&label=slingshot%2Dcli&color=0E1F43)](https://www.npmjs.com/package/@andrewconnell/slingshot-cli)

Slingshot is a self-hosted shortlink service that runs on Cloudflare Workers, D1, and KV. It is open source and multi-domain, with a data model that can later hold separate customers. It is managed primarily through an MCP server, so AI agents can create and maintain links directly. It replaces a hosted shortlink service with one you own and operate on your own Cloudflare account, so you keep your links and their data. Slingshot is built and maintained by Andrew Connell.

## Status

Slingshot is released and serves live shortlink domains. The product site is [slingshot.andrewconnell.com](https://slingshot.andrewconnell.com/). The redirect Worker (`packages/redirect`) serves the links, and the admin Worker (`packages/admin`) has GitHub and Microsoft sign-in, API tokens, and the REST API for domains, templates, tags and links. Each has a deploy workflow. The admin Worker runs the nightly click roll-up from Analytics Engine and the hourly link health check, and both Workers can export their logs over OpenTelemetry. To run your own, follow the setup guide in [`docs/setup.md`](docs/setup.md), or give your agent the [runbook](https://slingshot.andrewconnell.com/llms.txt). The CLI (`packages/cli`, `@andrewconnell/slingshot-cli`) migrates domains from short.io; its runbook is in [`packages/cli/README.md`](packages/cli/README.md).

## Prerequisites

- Node.js `>=22.19.0 <23` or `>=24.2.0`
- npm (ships with Node.js)

## Repository structure

```text
packages/       npm workspace packages
scripts/        repo tooling, TypeScript run directly by Node.js
site/           the product site, its own npm package
docs/           documentation and architecture decision records
.vscode/        shared editor settings
```

## Development

1. Install dependencies:

    ```shell
    npm install
    ```

1. Run the checks:

    ```shell
    npm run typecheck
    npm run typecheck:scripts
    npm test
    npm run test:scripts
    ```

## Documentation

- [Set up Slingshot](docs/setup.md)
- [Documentation index](docs/README.md)
- [Architecture decision records](docs/adrs/)
- [Build, code, and release](docs/build-code-release.md)

## License

[MIT](LICENSE)
