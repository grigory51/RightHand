import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import pkg from '../package.json' with { type: 'json' }
import { invoke, tools } from './tools.js'

const server = new McpServer(
  { name: pkg.name, version: pkg.version },
  { instructions: 'Use read_page for the active tab and get_selection for user-selected content.' },
)
for (const tool of tools) {
  const { name, description, inputSchema } = tool
  server.registerTool(name, { description, inputSchema }, async (args) => {
    const result = await invoke(tool.toRequest(args), process.argv[2], process.argv[3])
    if (result.image) return { content: [{ type: 'image', mimeType: 'image/jpeg', data: result.image }] }
    return {
      isError: !!result.error,
      content: [{ type: 'text', text: result.error ?? result.text ?? '' }],
    }
  })
}
await server.connect(new StdioServerTransport())
