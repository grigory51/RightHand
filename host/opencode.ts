import { z } from 'zod'

const config = z.looseObject({
  mcp: z.record(z.string(), z.unknown()).optional(),
  instructions: z.array(z.string()).default([]),
})

export function openCodeConfig(
  existing: string | undefined,
  command: string[],
  instructions: string,
): string {
  const settings = config.parse(JSON.parse(existing || '{}'))
  return JSON.stringify({
    ...settings,
    instructions: [...settings.instructions, instructions],
    mcp: { ...settings.mcp, righthand: { type: 'local', command, enabled: true } },
  })
}
