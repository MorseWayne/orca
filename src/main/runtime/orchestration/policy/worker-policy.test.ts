import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { observeWorkerStart } from './worker-policy'
import { describe, it, expect, vi } from 'vitest'
import { parseWorkerPolicy, evaluateRoute } from './worker-policy'
const source = `version: 1
limits: {runtime: 5, rootTask: 2, maxDepth: 1}
nativeDelegation: outsideScope
roles:
  build: {agent: codex, model: gpt-5.4, effort: high, surface: chat}
  inspect: {agent: claude, model: sonnet, effort: high, surface: chat}
  explore: {agent: dsh, model: deepseek/test, effort: high, surface: chat}
  check: {agent: antigravity, model: gemini-4-neon, effort: high, surface: terminal}
`
describe('worker policy', () => {
  it('observes without changing or logging the request', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-policy-'))
    const path = join(dir, 'policy.yaml')
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      writeFileSync(path, source)
      vi.stubEnv('ORCA_WORKER_POLICY_MODE', 'audit')
      vi.stubEnv('ORCA_WORKER_POLICY_FILE', path)
      observeWorkerStart(Object.freeze({ role: 'build', model: 'private-value' }))
      expect(log.mock.calls[0][1]).toContain('selection_conflict')
      expect(log.mock.calls[0][1]).not.toContain('private-value')
    } finally {
      vi.unstubAllEnvs()
      log.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('validates choices through the launch catalog', () => {
    const policy = parseWorkerPolicy(source)
    expect(evaluateRoute(policy, { role: 'build' }).selected?.model).toBe('gpt-5.4')
    expect(evaluateRoute(policy, { role: 'check' }).selected?.agent).toBe('antigravity')
    expect(evaluateRoute(policy, { role: 'inspect', agent: 'codex' }).reason).toBe(
      'selection_conflict'
    )
    expect(evaluateRoute(policy, { role: 'constructor' }).reason).toBe('unknown_role')
    expect(evaluateRoute(policy, { role: 'explore', terminal: 'term_a' }).reason).toBe('reuse')
    expect(evaluateRoute(policy, { on: 'server' }).reason).toBe('remote')
    expect(
      evaluateRoute({ ...policy, nativeDelegation: 'disabledRequired' }, { role: 'build' }).reason
    ).toBe('native_delegation_unverified')
  })
  it.each([
    `${source  }version: 1`,
    `${source  }extra: 2`,
    source.replace('runtime: 5', 'runtime: -1'),
    source.replace('rootTask: 2', 'rootTask: &r 2, run: *r'),
    source.replace(
      'deepseek/test, effort: high, surface: chat',
      'deepseek/test, effort: high, surface: terminal'
    ),
    ' '.repeat(65537)
  ])('rejects invalid policies %#', (value) => {
    expect(() => parseWorkerPolicy(value)).toThrow()
  })
})
