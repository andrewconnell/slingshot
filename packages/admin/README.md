# @andrewconnell/slingshot-admin

The `slingshot-admin` Worker serves the REST API, the MCP server, OAuth sign-in, the discovery documents, and the scheduled jobs. It never persists invocation logs, because its requests carry OAuth codes and tokens in query strings. For now every request answers `501 Not Implemented`.
