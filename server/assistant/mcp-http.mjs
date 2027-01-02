// The in-app tools have their own name, distinct from the external "dayjob" connection.
export const MCP_SERVER_NAME = 'dayjob_app';

// One MCP exchange with a local assistant. Nothing is kept between requests: each
// POST gets a fresh server, and callTool runs the tool for the conversation the request's token names.
export async function handleMcp({ request, response, body, tools, callTool }) {
  const [{ McpServer }, { StreamableHTTPServerTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/mcp.js'),
    import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
  ]);
  if (response.destroyed) return;
  const server = new McpServer({ name: 'dayjob-assistant', version: '1.0.0' });
  for (const tool of tools.list) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: tool.shape,
      annotations: { readOnlyHint: tool.tier === 'read', destructiveHint: false, idempotentHint: tool.tier === 'read', openWorldHint: ['run_search', 'find_company_board', 'follow_company'].includes(tool.name) || tool.tier === 'browser' },
    }, async input => {
      const outcome = await callTool(tool.name, input);
      // 看页面: a picture is image content beside the words (the SDK's ImageContent: data in base64, mimeType).
      return { content: [{ type: 'text', text: outcome.content }, ...(outcome.image ? [{ type: 'image', data: outcome.image.data, mimeType: outcome.image.mimeType }] : [])],
        ...(outcome.ok ? {} : { isError: true }) };
    });
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  // Losing the client mid-call clears the SDK's pending JSON response without resolving it.
  // The HTTP exchange ends here. The reply still waits for the tool itself in live.running.
  const closed = Promise.withResolvers();
  response.once('close', () => {
    closed.resolve();
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await Promise.race([transport.handleRequest(request, response, body), closed.promise]);
}
