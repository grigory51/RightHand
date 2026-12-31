import { z } from 'zod'
import { invoke, tools } from './tools.js'

export default function activate(pi: {
  registerTool(tool: {
    name: string
    label: string
    description: string
    parameters: object
    execute(id: string, args: unknown): Promise<object>
  }): void
}) {
  for (const tool of tools) {
    pi.registerTool({
      // Pi forwards the name to model providers that disallow dots in function names.
      name: 'righthand_' + tool.name.replaceAll('.', '_'),
      label: 'RightHand · ' + tool.name,
      description: tool.description,
      parameters: z.toJSONSchema(tool.inputSchema, { target: 'draft-7', io: 'input' }),
      async execute(_id, args) {
        const result = await invoke(tool.toRequest(args))
        if (result.error) throw Error(result.error)
        return {
          content: [
            result.image
              ? { type: 'image', data: result.image, mimeType: 'image/jpeg' }
              : { type: 'text', text: result.text },
          ],
          details: {},
        }
      },
    })
  }
}
