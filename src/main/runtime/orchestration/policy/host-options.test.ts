import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workerSelectionRefusal } from '../../../native-chat/agent-session-wire/options/worker-selection-lock'
import { it, expect } from 'vitest'
import { createCatalogMutationFixture } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-catalog-mutation.test-fixture'
import { REST_TEST_CALLER } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
it.each(['codex', 'claude'] as const)(
  'applies a %s worker lock in the host setOption path without locking ordinary chats',
  async (agent) => {
    const dir = mkdtempSync(join(tmpdir(), 'worker-host-'))
    const fixture = await createCatalogMutationFixture(dir, agent)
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
      await fixture.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
