import { openTestAgentSessionDatabase } from '../../agent-session/records/agent-session-record-store-test-harness'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workerSelectionRefusal } from '../../../native-chat/agent-session-wire/options/worker-selection-lock'
import { it, expect, vi } from 'vitest'
import { createCatalogMutationFixture } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-catalog-mutation.test-fixture'
import { REST_TEST_CALLER } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
it.each(['codex', 'claude'] as const)(
  'applies a %s worker lock in the host setOption path without locking ordinary chats',
  async (agent) => {
    const dir = mkdtempSync(join(tmpdir(), 'worker-host-'))
    const fixture = await createCatalogMutationFixture(dir, agent).catch((error: unknown) => {
      rmSync(dir, { recursive: true, force: true })
      throw error
    })
    try {
      const { rig, request, model } = fixture
      const host = rig.host
      host.deps.workerSelectionLock = () => ({ agent, model, effort: 'high', drift: null })
      for (const key of ['model', 'effort']) {
        const response = await host.setOption(REST_TEST_CALLER, request(key, 'different'))
        expect(response).toMatchObject({
          ok: false,
          refusal: { message: expect.stringContaining('locked') }
        })
      }
      if (agent === 'claude') {
        for (const value of ['true', 'false']) {
          expect(await host.setOption(REST_TEST_CALLER, request('fastMode', value))).toMatchObject({
            ok: false,
            refusal: { message: expect.stringContaining('locked') }
          })
        }
        for (const fastMode of ['true', 'unknown', undefined]) {
          const options = { model, effort: 'high', ...(fastMode ? { fastMode } : {}) }
          expect(
            workerSelectionRefusal(host.deps, 'active', { provider: agent, options })?.ok
          ).toBe(false)
        }
        expect(
          workerSelectionRefusal(host.deps, 'active', {
            provider: agent,
            options: { model, effort: 'high', fastMode: 'false' }
          })
        ).toBeUndefined()
      }
      host.deps.workerSelectionLock = () => undefined
      if (agent === 'claude') {
        expect(await host.setOption(REST_TEST_CALLER, request('fastMode', 'true'))).toMatchObject({
          ok: true
        })
      }
      expect(await host.setOption(REST_TEST_CALLER, request('model', model))).toMatchObject({
        ok: true
      })
    } finally {
      try {
        await fixture.dispose()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }
)

it('keeps the catalog profile until the SQL workers have finished closing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-host-close-'))
  try {
    const fixture = await createCatalogMutationFixture(dir, 'codex')
    const root = fixture.rig.root
    const db = await openTestAgentSessionDatabase(root)
    const close = db.close.bind(db)
    const failure = new Error('test failure after SQL worker exit')
    const spy = vi.spyOn(db, 'close').mockImplementation(async () => {
      await close()
      expect(existsSync(root)).toBe(true)
      // A detached close would lose this failure even on systems that unlink open files.
      throw failure
    })
    try {
      await expect(fixture.dispose()).rejects.toBe(failure)
      expect(existsSync(root)).toBe(false)
    } finally {
      spy.mockRestore()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
