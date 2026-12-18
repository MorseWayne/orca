import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { composeStructuredLaunch } from '../../agent-session/launch/structured-agent-launch-composition'
import {
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  sessionRecord
} from '../../rpc/orchestration/callers/session.test-fixture'
import { parseWorkerPolicy } from './worker-policy'
import * as routes from './route-storage'
import * as app from '../../../../shared/app-lifecycle/app-environment'
import {
  structuredWorkerIdentities,
  mintStructuredWorkerPaneKey,
  mintStructuredWorkerHandle,
  structuredWorkerProcessIncarnation
} from '../terminal-authority/structured-sessions/structured-worker-identity'
const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRef.current,
  onStructuredAgentSessionHostChanged: () => () => {}
}))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it.each(['codex', 'claude'] as const)(
  'seals a %s Chat on its own host, never as the paired device',
  async (provider) => {
    const h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [SESSION_X]
    }))
    try {
      const cwd = '/test/worktree'
      const profile = '/test/profile'
      const cli = '/test/profile/cli/bin/orca'
      vi.spyOn(app, 'hasAppEnvironment').mockReturnValue(true)
      vi.spyOn(app, 'getAppEnvironment').mockReturnValue({
        getPath: () => profile,
        getAppPath: () => '/test',
        getVersion: () => 'test',
        isPackaged: () => true,
        getCliLauncherPath: () => cli,
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })
      const source = JSON.stringify({
        version: 1,
        limits: { runtime: 3, rootTask: 2, maxDepth: 1 },
        nativeDelegation: 'outsideScope',
        roles: {
          review: { surface: 'chat', model: 'example', agent: 'codex', effort: 'high' },
          ignored: { surface: 'terminal', model: 'example', agent: 'claude', effort: 'high' }
        }
      })
      const policy = parseWorkerPolicy(source)
      vi.spyOn(routes, 'secureDirectory').mockImplementation(() => {})
      const lookup = vi.spyOn(routes, 'readRoutes').mockReturnValue({
        source,
        policy,
        rows: Object.entries(policy.roles).map(([role, row]) => ({ role, ...row })),
        path: 'fixture',
        gid: 42,
        mode: 0o640,
        hostId: 'test',
        version: 'fixture'
      })
      vi.stubEnv('ORCA_WORKER_POLICY_FILE', '/etc/orca/worker-policy.yaml')
      vi.stubEnv('ORCA_WORKER_POLICY_MODE', 'enforce')
      vi.stubEnv('ORCA_WORKER_COORDINATOR_WORKTREE', cwd)
      const definition = provider === 'codex' ? CODEX_STRUCTURED_AGENT : CLAUDE_STRUCTURED_AGENT
      const record = {
        ...sessionRecord(SESSION_X),
        provider,
        providerHandleChain: [],
        accountHome: agentSessionAccountHome(definition, '/test/home')
      }
      const spawn = composeStructuredLaunch<{ text: string | null }>(
        definition,
        {
          store: {
            selectWritableRecord: () => ({ kind: 'writable', record }),
            requireWritableRecord: () => record,
            pinLaunchDirectory: async () => record
          },
          resolveWorkspacePath: async () => cwd,
          resolveBaseEnvironment: async () => ({}),
          resolveAgentEnvironment: async () => ({}),
          resolveInstructions: async () => 'prior'
        },
        async (basis) => ({
          launch: { text: await basis.instructions() },
          env: {},
          inheritedEnvToDelete: []
        })
      )
      const launch = () =>
        spawn({
          identity: {
            sessionId: record.sessionId,
            workspaceId: record.location.workspaceId,
            hostId: record.location.executionHostId,
            agent: provider,
            providerHandle: null
          },
          spawnToken: 'fixture'
        })
      const child = await launch()
      const eligible = process.platform === 'linux' && process.getuid?.() !== 0
      if (eligible) {
        expect(child.text).toContain('prior\n\nOrca managed coordination')
        expect(child.text).toContain('["review"]')
        expect(child.text).not.toContain('ignored')
        expect(child.text).toContain('--role')
        expect(child.commandEnv?.ORCA_CLI_COMMAND).toBe(cli)
      } else {
        expect(child.text).toBe('prior')
      }
      expect(child.env.ORCA_AGENT_SESSION_ID).toBe(SESSION_X)
      expect(child.env.ORCA_USER_DATA_PATH).toBe(profile)
      h.records.set(SESSION_X, record)
      const request = () =>
        orchestrationRequest(
          'orchestration.runCreate',
          { objective: 'read fixture' },
          { sessionId: child.env.ORCA_AGENT_SESSION_ID }
        )
      expect(await h.dispatchStreaming(request(), 'paired-test')).toMatchObject({
        ok: false,
        error: { code: 'session_caller_host_boundary' }
      })
      const run = resultOf(await h.dispatch(request())).run
      expect(h.db.getRun(idOf(run))).toMatchObject({ coordinator_orca_session_id: SESSION_X })
      h.records.set(SESSION_X, { ...record, lease: { ...record.lease, unreconciled: true } })
      expect(await h.dispatch(request())).toMatchObject({
        ok: false,
        error: { code: 'session_caller_not_live' }
      })
      lookup.mockClear()
      vi.stubEnv('ORCA_WORKER_POLICY_MODE', 'audit')
      expect((await launch()).text).toBe('prior')
      vi.stubEnv('ORCA_WORKER_POLICY_MODE', 'enforce')
      vi.stubEnv('ORCA_WORKER_COORDINATOR_WORKTREE', '/elsewhere')
      expect((await launch()).text).toBe('prior')
      vi.stubEnv('ORCA_WORKER_COORDINATOR_WORKTREE', cwd)
      const identity = structuredWorkerIdentities.register({
        sessionId: SESSION_X,
        handle: mintStructuredWorkerHandle(),
        agent: provider,
        paneKey: mintStructuredWorkerPaneKey(SESSION_X),
        processIncarnation: structuredWorkerProcessIncarnation(SESSION_X),
        worktreeId: record.location.workspaceId,
        hostScope: { kind: 'local', hostId: 'local' }
      })
      const worker = await launch()
      expect(worker.text).toBe('prior')
      expect(worker.env.ORCA_TERMINAL_HANDLE).toBe(identity.handle)
      expect(lookup).not.toHaveBeenCalled()
    } finally {
      h.close()
    }
  }
)
