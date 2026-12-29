import { readFile } from 'node:fs/promises'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import pkg from '../package.json' with { type: 'json' }
import { invoke, tools } from './tools.js'

const server = new McpServer(
  { name: pkg.name, version: pkg.version },
  { instructions: await readFile(new URL('./instructions.md', import.meta.url), 'utf8') },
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
