import { z } from 'zod'

export type StyleScope = 'site' | 'page'

// Older versions also saved rules for directory prefixes.
export const savedStyle = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).max(64),
  css: z.string().min(1).max(65536),
  url: z.string().max(65536),
  scope: z.enum(['site', 'page', 'section']),
  enabled: z.boolean(),
}).refine(({ url, scope }) => {
  const page = URL.parse(url)
  return page && /^https?:$/.test(page.protocol) && url === page.origin + page.pathname &&
    (scope !== 'site' || page.pathname === '/')
})

export type SavedStyle = z.infer<typeof savedStyle>
export type Style = Omit<SavedStyle, 'enabled'>

// Scope and URL always change together. A missing style in the browser snapshot means deletion.
export const styleChanges = z.record(z.uuid(), z.union([
  z.literal('all'), z.strictObject({ replaces: z.array(z.uuid()).min(1) }), z.array(z.enum(['name', 'css', 'scope', 'enabled'])),
]))
export type StyleChanges = z.infer<typeof styleChanges>
