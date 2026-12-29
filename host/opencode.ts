import { z } from 'zod'

const config = z.looseObject({ mcp: z.record(z.string(), z.unknown()).optional() })

export function openCodeConfig(existing: string | undefined, command: string[]): string {
  const settings = config.parse(JSON.parse(existing || '{}'))
  return JSON.stringify({
    ...settings,
    mcp: { ...settings.mcp, righthand: { type: 'local', command, enabled: true } },
  })
}
