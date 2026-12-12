// Answers /mcp after auth until issue #6 replaces it in
// apiHandlers['/mcp'] with the Agents SDK handler, whose tools read
// parseAuthProps(getMcpAuthContext().props).
export const mcpPlaceholder = {
  fetch(): Response {
    return Response.json(
      {
        jsonrpc: '2.0',
        error: { code: -32601, message: 'MCP tools are not available yet.' },
        id: null,
      },
      { status: 501 },
    );
  },
};
