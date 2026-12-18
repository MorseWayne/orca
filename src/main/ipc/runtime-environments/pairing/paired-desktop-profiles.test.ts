import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { pairedRuntimeConnectionToken } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  EXCHANGE_PAIRING_TICKET_METHOD,
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
} from '../../../../shared/remote-runtime/pairing/ticket-exchange-capability'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { verifyAndAddRuntimeEnvironmentFromPairingCode } from './runtime-environment-pairing-verification'

const send = vi.hoisted(() => vi.fn())
vi.mock('../../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: send
}))

it('saves separate desktop credentials for the same server through the Electron pairing handler', async () => {
  const key = Buffer.alloc(32, 7).toString('base64')
  const profiles = [0, 1].map(() => mkdtempSync(join(tmpdir(), 'orca-test-desktop-')))
  const tokens: string[] = []
  send.mockImplementation(async (connection, method, params) => {
    expect(connection.hostPublicKeyB64).toBe(key)
    if (method === EXCHANGE_PAIRING_TICKET_METHOD) {
      tokens.push(params.deviceToken)
      return { ok: true, result: {} }
    }
    expect(method).toBe('status.get')
    return {
      ok: true,
      result: {
        runtimeId: 'shared-host',
        deviceScope: 'runtime',
        rendererGraphEpoch: 0,
        graphStatus: 'unavailable',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
        capabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY]
      }
    }
  })
  try {
    const ids: string[] = []
    for (const [i, profile] of profiles.entries()) {
      const result = await verifyAndAddRuntimeEnvironmentFromPairingCode(profile, {
        name: 'Test server',
        pairingCode: encodePairingOffer({
          v: 2,
          endpoint: 'ws://192.0.2.1:9000',
          publicKeyB64: key,
          deviceToken: `test-ticket-${i}`
        })
      })
      if (!result.ok) {
        throw new Error(result.message)
      }
      expect(result.runtimeStatus.runtimeId).toBe('shared-host')
      ids.push(result.environment.id)
      expect(send.mock.calls[i * 3][7]).toEqual(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
    }
    expect(send.mock.calls.map((call) => call[1])).toEqual([
      'status.get',
      EXCHANGE_PAIRING_TICKET_METHOD,
      'status.get',
      'status.get',
      EXCHANGE_PAIRING_TICKET_METHOD,
      'status.get'
    ])
    expect(new Set(tokens).size).toBe(2)
    for (const [i, profile] of profiles.entries()) {
      const saved = getPreferredPairedRuntimeConnection(await resolveEnvironment(profile, ids[i]))
      expect(saved.hostPublicKeyB64).toBe(key)
      expect(pairedRuntimeConnectionToken(saved)).toBe(tokens[i])
      expect(pairedRuntimeConnectionToken(send.mock.calls[i * 3 + 2][0])).toBe(tokens[i])
    }
  } finally {
    for (const dir of profiles) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
