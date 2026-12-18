import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
      host.deps.workerSelectionLock = () => undefined
      expect(await host.setOption(REST_TEST_CALLER, request('model', model))).toMatchObject({
        ok: true
      })
    } finally {
      await fixture.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
