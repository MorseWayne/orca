import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WORKER_ROLE_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

describe('CLI orchestration worker-start --retry-of params', () => {
  afterEach(() => vi.restoreAllMocks())

  it('does not send role requests to older hosts and preserves the role on upgraded hosts', async () => {
    const capabilities: string[] = [
      ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
      ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
    ]
    const forwarded: unknown[] = []
    const client = {
      call: async (method: string, params: unknown) => {
        if (method === 'status.get') {
          return { result: { capabilities }, meta: { runtimeId: 'rt_cli' } }
        }
        if (method === 'orchestration.workerStart') {
          forwarded.push(params)
        }
        return {
          result: { dispatchId: 'ctx_new', taskId: 'task_1', state: 'ready' },
          meta: { runtimeId: 'rt_cli' }
        }
      }
    } as unknown as RuntimeClient
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const launch = () =>
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map([
          ['task', 'task_1'],
          ['from', 'term_coord'],
          ['role', 'build']
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
    await expect(launch()).rejects.toThrow('cannot accept worker roles')
    expect(forwarded).toHaveLength(0)
    capabilities.push(WORKER_ROLE_CAPABILITY)
    await launch()
    expect(forwarded).toMatchObject([{ task: 'task_1', role: 'build' }])
  })

  it('leaves worktree undefined when omitted on --retry-of and forwards it when explicit', async () => {
    const calls: { method: string; params: Record<string, unknown> | undefined }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI worker-start handler calls only client.call.
    const client = {
      call: async (method: string, params?: Record<string, unknown>) => {
        calls.push({ method, params })
        if (method === 'status.get') {
          return {
            result: { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] },
            meta: { runtimeId: 'rt_cli' }
          }
        }
        return {
          result: { dispatchId: 'ctx_new', taskId: 'task_1', state: 'ready' },
          meta: { runtimeId: 'rt_cli' }
        }
      }
    } as unknown as RuntimeClient
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['task', 'task_1'],
          ['retry-of', 'ctx_prev'],
          ['agent', 'claude'],
          ['from', 'term_coord'],
          ['full', true]
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
      const omittedCall = calls.findLast((call) => call.method === 'orchestration.workerStart')
      expect(omittedCall?.params).toMatchObject({
        task: 'task_1',
        retryOf: 'ctx_prev',
        agent: 'claude',
        worktree: undefined
      })

      await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['task', 'task_1'],
          ['retry-of', 'ctx_prev'],
          ['worktree', 'id:repo::other'],
          ['agent', 'claude'],
          ['from', 'term_coord'],
          ['full', true]
        ]),
        client,
        cwd: '/tmp',
        json: true
      })
      const explicitCall = calls.findLast((call) => call.method === 'orchestration.workerStart')
      expect(explicitCall?.params).toMatchObject({
        task: 'task_1',
        retryOf: 'ctx_prev',
        worktree: 'id:repo::other'
      })
    } finally {
      output.mockRestore()
    }
  })
})
