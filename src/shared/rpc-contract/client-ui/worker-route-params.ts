import { z } from 'zod'

export const roleId = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)
export const route = z.strictObject({
  agent: z.enum(['codex', 'claude', 'dsh', 'antigravity']),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:@#+-]{0,255}$/),
  effort: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  surface: z.enum(['chat', 'terminal'])
})
export const roleRows = z
  .array(route.extend({ role: roleId }))
  .min(1)
  .max(128)
export type RoleRow = z.infer<typeof roleRows>[number]
export const draftRequest = z.strictObject({
  runtimeId: z.string().min(1).max(256),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  rows: roleRows,
  submit: z.boolean()
})
export const routeView = z.strictObject({
  protocol: z.literal(1),
  runtimeId: z.string().min(1),
  hostId: z.string().regex(/^[a-f0-9]{32}$/),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  mode: z.enum(['enforce', 'audit']),
  nativeDelegation: z.enum(['outsideScope', 'disabledRequired']),
  rows: roleRows,
  pending: z
    .strictObject({
      document: z.string(),
      digest: z.string(),
      state: z.enum(['pending', 'applied', 'conflict'])
    })
    .nullable()
})
export type RouteView = z.infer<typeof routeView>
