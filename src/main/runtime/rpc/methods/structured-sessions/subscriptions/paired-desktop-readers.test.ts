import { expect, it, vi } from 'vitest'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { dispatcher } from '../protocol/structured-agent-session-rpc.test-fixture'
import { request } from '../protocol/structured-agent-session-rpc-client.test-fixture'

// Both desktop platforms advertise this capability set. These are in-process
// device contexts, not a pairing handshake or an OS-specific Electron launch.
it('allows two paired readers on existing host chats and reconnects without starting a second provider', async () => {
  const rig = await createQueuedMessageTestRig()
  const first = HOST_TEST_SESSION
  const second = 'session-beta'
  const cleanup = new Map<string, () => void>()
  const rpc = dispatcher({
    registerSubscriptionCleanup: (key: string, release: () => void) => cleanup.set(key, release),
    cleanupSubscription: (key: string) => {
      cleanup.get(key)?.()
      cleanup.delete(key)
    }
  })
  function reader(device: string, connectionId: string) {
    const abort = new AbortController()
    async function open(method: string, params: unknown) {
      const frames: unknown[] = []
      await rpc.dispatchStreaming(
        request(method, params),
        (raw) => {
          const response = JSON.parse(raw)
          frames.push(response.ok ? response.result : response.error)
        },
        {
          clientKind: 'runtime',
          connectionId,
          pairedDeviceId: device,
          callerScope: { kind: 'runtime-paired', grants: [] },
          clientCapabilities: [...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES],
          signal: abort.signal
        }
      )
      return frames
    }
    return { open, close: () => abort.abort() }
  }
  const a = reader('desktop-a', 'socket-a')
  const b = reader('desktop-b', 'socket-b')
  const again = reader('desktop-b', 'socket-c')
  try {
    const params = hostTestAttachParams(null, {
      envelope: {
        sessionId: second,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      providerHandle: { kind: 'codex', threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f61' }
    })
    expect(await rig.host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
    setStructuredAgentSessionHost(rig.host)
    const submission = await rig.workingSend()
    const launched = rig.dispatch.mock.calls.length
    const fence = rig.store.getConversation(first)?.currentFence
    expect(launched).toBe(1)
    const openChat = async (client: typeof a, sessionId: string) => {
      const frames = await client.open('agentSession.subscribe', { sessionId })
      await vi.waitFor(
        () =>
          expect(frames).toContainEqual(expect.objectContaining({ type: 'snapshot', sessionId })),
        { timeout: 4000 }
      )
      return frames
    }
    const [aFirst, bFirst, aSecond, bSecond] = await Promise.all([
      openChat(a, first),
      openChat(b, first),
      openChat(a, second),
      openChat(b, second)
    ])
    for (const frames of [aFirst, bFirst]) {
      expect(JSON.stringify(frames)).toContain(submission)
    }
    for (const frames of [aSecond, bSecond]) {
      expect(JSON.stringify(frames)).not.toContain(submission)
    }
    expect(cleanup.size).toBe(4)
    b.close()
    expect(cleanup.size).toBe(2)
    const held = bFirst.length
    await rig.settleAccepted(submission, 'accepted-1')
    await vi.waitFor(() => expect(JSON.stringify(aFirst)).toContain('accepted-1'), {
      timeout: 4000
    })
    expect(bFirst).toHaveLength(held)
    const resumed = await openChat(again, first)
    expect(JSON.stringify(resumed)).toContain('accepted-1')
    expect(rig.store.getConversation(first)?.currentFence).toBe(fence)
    expect(rig.dispatch).toHaveBeenCalledTimes(launched)
  } finally {
    a.close()
    b.close()
    again.close()
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
  expect(cleanup.size).toBe(0)
}, 20000)
