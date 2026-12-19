// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WorkerRoutes } from './WorkerRoutes'

const state = vi.hoisted(() => ({
  rpc: vi.fn(),
  revision: 1,
  online: true,
  generation: 0,
  listeners: new Set<() => void>()
}))
vi.mock('@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots', () => ({
  hostModelCatalogGeneration: () => state.generation,
  subscribeHostModelCatalogForgotten: (listener: () => void) => {
    state.listeners.add(listener)
    return () => {
      state.listeners.delete(listener)
    }
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: state.rpc }))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', () => ({
  onRuntimeEnvironmentRevisionsPublished: () => () => {},
  getRuntimeEnvironmentRevision: () => state.revision
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusSelector: () => state.online
}))
vi.mock('../host-scope/use-host-setting', () => ({ useSettingsHostLabel: () => 'Hosted Linux' }))
const row = { role: 'build', agent: 'codex', model: 'gpt-5.4', effort: 'high', surface: 'chat' }
const view = {
  protocol: 1,
  runtimeId: 'server',
  hostId: 'a'.repeat(32),
  version: 'b'.repeat(64),
  mode: 'audit',
  nativeDelegation: 'disabledRequired',
  rows: [row],
  pending: null
}
function pane(id: string) {
  return (
    <WorkerRoutes scope={{ target: { kind: 'environment', environmentId: id }, available: true }} />
  )
}
afterEach(() => {
  cleanup()
  state.rpc.mockReset()
  state.online = true
  state.generation = 0
  state.revision = 1
})
it('edits, previews, confirms a draft, then reads the host again', async () => {
  const updated = { ...row, effort: 'medium' }
  const pending = {
    state: 'pending',
    document: JSON.stringify({ rows: [updated] }),
    digest: 'c'.repeat(64)
  }
  state.rpc
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ ...view, pending })
    .mockResolvedValueOnce({
      ...view,
      version: 'f'.repeat(64),
      rows: [updated],
      pending: { ...pending, state: 'applied' }
    })
  render(pane('linux'))
  await screen.findByDisplayValue('high')
  fireEvent.click(screen.getByText('Add role'))
  expect(screen.getAllByText('Remove')).toHaveLength(2)
  fireEvent.click(screen.getAllByText('Remove')[1])
  fireEvent.click(screen.getByText('Manual entry (unverified)'))
  fireEvent.change(screen.getByLabelText('Reasoning effort'), { target: { value: 'medium' } })
  fireEvent.click(screen.getByText('Review unsent changes'))
  await screen.findByText('Confirm and submit draft')
  expect(state.rpc).toHaveBeenCalledTimes(2)
  expect(state.rpc.mock.calls[1][2]).toMatchObject({ submit: false })
  fireEvent.click(screen.getByText('Confirm and submit draft'))
  await screen.findByLabelText('Administrator draft')
  expect(state.rpc.mock.calls[2]).toEqual([
    { kind: 'environment', environmentId: 'linux' },
    'settings.workerRouteDraft',
    { runtimeId: 'server', version: view.version, rows: [updated], submit: true },
    expect.objectContaining({
      expectedEnvironmentPairingRevision: 1,
      expectedEnvironmentRuntimeId: 'server'
    })
  ])
  fireEvent.click(screen.getByText('Read back from server'))
  await screen.findByText(/Applied · server file/)
  await screen.findByDisplayValue('medium')
})
it('ignores a late response when changing host, then reloads after reconnect and refuses a downgrade', async () => {
  let release: (v: unknown) => void = () => {}
  state.rpc
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      })
    )
    .mockResolvedValueOnce({ ...view, rows: [{ ...row, role: 'other' }] })
    .mockResolvedValueOnce({ protocol: 0 })
  const screenHost = render(pane('one'))
  screenHost.rerender(pane('two'))
  await screen.findByDisplayValue('other')
  release(view)
  await waitFor(() => expect(screen.queryByDisplayValue('build')).toBeNull())
  state.online = false
  screenHost.rerender(pane('two'))
  expect(screen.queryByDisplayValue('other')).toBeNull()
  state.online = true
  state.revision = 2
  screenHost.rerender(pane('two'))
  await screen.findByRole('alert')
  expect(screen.queryByText('Add role')).toBeNull()
  expect(state.rpc.mock.calls[2][3].expectedEnvironmentPairingRevision).toBe(2)
})
it('surfaces server refusal without a submit or a local fallback', async () => {
  state.rpc.mockResolvedValueOnce(view).mockRejectedValueOnce(new Error('Policy changed'))
  render(pane('linux'))
  await screen.findByDisplayValue('high')
  fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'audit' } })
  fireEvent.click(screen.getByText('Review unsent changes'))
  await screen.findByText(/Policy changed/)
  expect(screen.queryByText('Confirm and submit draft')).toBeNull()
  expect(state.rpc).toHaveBeenCalledTimes(2)
})
const scopeList = {
  hostScope: { hostIds: ['local'], omittedHostIds: [] },
  worktrees: [
    { id: 'work', hostId: 'local', path: '/linux/project' },
    { id: 'remote', hostId: 'ssh:one', path: '/foreign' }
  ]
}
const listing = () => ({
  origin: 'probe',
  fetchedAt: Date.now(),
  models: [
    { id: 'Model-X', label: 'Account model', efforts: [{ value: 'medium', label: 'Medium' }] }
  ]
})
async function openList() {
  render(pane('linux'))
  fireEvent.click(await screen.findByText('Browse server workspaces'))
  const select = await screen.findByLabelText('Catalog workspace')
  expect(screen.queryByText('/foreign')).toBeNull()
  fireEvent.change(select, { target: { value: 'work' } })
  fireEvent.click(screen.getByText('List codex models'))
}
it('pins catalog discovery to the paired host and workspace and keeps exact unlisted values', async () => {
  state.rpc
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(scopeList)
    .mockResolvedValueOnce(listing())
  await openList()
  await screen.findByText(/Account model/)
  expect(screen.getByText('gpt-5.4 (unlisted)')).toBeTruthy()
  const [target, method, params, options] = state.rpc.mock.calls[2]
  expect(target).toEqual({ kind: 'environment', environmentId: 'linux' })
  expect(method).toBe('preflight.agentModels')
  expect(params).toEqual({ agent: 'codex', worktreeId: 'work', worktreeHostId: 'local' })
  expect(
    options.paramsForStatus({
      runtimeId: 'server',
      capabilities: ['agent-session.coherent-model-catalog.v1']
    })
  ).toEqual(params)
  expect(options.expectedEnvironmentRuntimeId).toBe('server')
  expect(options.expectedEnvironmentPairingRevision).toBe(1)
  expect(() => options.paramsForStatus({ runtimeId: 'wrong' })).toThrow()
  expect(() => options.paramsForStatus({ runtimeId: 'server', capabilities: [] })).toThrow()
  fireEvent.change(screen.getByLabelText('Model ID'), { target: { value: 'Model-X' } })
  expect(screen.getByText('high (unlisted)')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Reasoning effort'), { target: { value: 'medium' } })
  expect(screen.getByText(/Model-X · medium/)).toBeTruthy()
  expect(screen.queryByText('Manual entry (unverified)')).toBeNull()
})
it.each([
  ['Empty', { ...listing(), models: [] }],
  ['Unknown', { origin: 'unknown' }],
  ['Unknown', { ...listing(), fetchedAt: 0 }],
  ['Unavailable', { origin: 'unknown', unavailable: { reason: 'notSignedIn' } }]
])('distinguishes %s without local fallback', async (label, result) => {
  state.rpc
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(scopeList)
    .mockResolvedValueOnce(result)
  await openList()
  await screen.findByText(new RegExp(`^${label} ·`))
  expect(screen.getByDisplayValue('gpt-5.4')).toBeTruthy()
  expect(state.rpc).toHaveBeenCalledTimes(3)
})
it('handles unsupported discovery and requires explicit manual entry', async () => {
  state.rpc
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(scopeList)
    .mockRejectedValueOnce({ code: 'method_not_found' })
  await openList()
  await screen.findByText(/Unsupported · update/)
  expect(screen.getByLabelText('Model ID').hasAttribute('readonly')).toBe(true)
  fireEvent.click(screen.getByText('Manual entry (unverified)'))
  expect(screen.getByLabelText('Model ID').hasAttribute('readonly')).toBe(false)
  expect(state.rpc).toHaveBeenCalledTimes(3)
})
it('drops late model replies across a host switch', async () => {
  let release: (value: unknown) => void = () => {}
  state.rpc
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(scopeList)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      })
    )
    .mockResolvedValueOnce({ ...view, runtimeId: 'second' })
  const host = render(pane('one'))
  fireEvent.click(await screen.findByText('Browse server workspaces'))
  fireEvent.change(await screen.findByLabelText('Catalog workspace'), { target: { value: 'work' } })
  fireEvent.click(screen.getByText('List codex models'))
  await waitFor(() => expect(state.rpc).toHaveBeenCalledTimes(3))
  host.rerender(pane('two'))
  await screen.findByText(/Runtime second/)
  expect(state.rpc.mock.calls[2][3].signal.aborted).toBe(true)
  release(listing())
  await waitFor(() => expect(screen.queryByText(/Account model/)).toBeNull())
})

it('drops models on account invalidation and keeps saved choices', async () => {
  state.rpc
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(scopeList)
    .mockResolvedValueOnce(listing())
  render(pane('linux'))
  fireEvent.click(await screen.findByText('Browse server workspaces'))
  fireEvent.change(await screen.findByLabelText('Catalog workspace'), { target: { value: 'work' } })
  fireEvent.click(screen.getByText('List codex models'))
  await screen.findByText(/Account model/)
  act(() => {
    state.generation++
    for (const notify of state.listeners) {
      notify()
    }
  })
  expect(screen.queryByText(/Account model/)).toBeNull()
  expect(screen.getByDisplayValue('gpt-5.4')).toBeTruthy()
})
it('requires verified workspace coverage and never selects a peer', async () => {
  state.rpc
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ ...scopeList, hostScope: undefined })
  render(pane('linux'))
  fireEvent.click(await screen.findByText('Browse server workspaces'))
  await screen.findByText(/local workspace ownership unavailable/)
  expect(screen.queryByLabelText('Catalog workspace')).toBeNull()
  expect(state.rpc).toHaveBeenCalledTimes(2)
})
it('reads the same remote file through independent pairing IDs after a second desktop reconnects', async () => {
  let remote = view
  state.rpc.mockImplementation(async (target, method) => {
    expect(target.kind).toBe('environment')
    expect(method).toBe('settings.workerRoutes')
    return remote
  })
  const a = render(pane('paired-on-client-a'))
  const b = render(pane('paired-on-client-b'))
  await screen.findAllByDisplayValue('build')
  await waitFor(() => expect(screen.getAllByDisplayValue('build')).toHaveLength(2))
  state.online = false
  b.rerender(pane('paired-on-client-b'))
  expect(screen.getAllByDisplayValue('build')).toHaveLength(1)
  remote = { ...view, version: 'd'.repeat(64), rows: [{ ...row, role: 'approved' }] }
  state.online = true
  state.revision++
  b.rerender(pane('paired-on-client-b'))
  await screen.findByDisplayValue('approved')
  fireEvent.click(within(a.container).getByText('Read back from server'))
  await waitFor(() => expect(screen.getAllByDisplayValue('approved')).toHaveLength(2))
  expect(state.rpc.mock.calls.map(([target]) => target.environmentId)).toEqual([
    'paired-on-client-a',
    'paired-on-client-b',
    'paired-on-client-b',
    'paired-on-client-a'
  ])
  expect(state.rpc.mock.calls[2][3].expectedEnvironmentPairingRevision).toBe(2)
})
