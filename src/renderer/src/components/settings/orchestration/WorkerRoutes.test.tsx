// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkerRoutes } from './WorkerRoutes'

const state = vi.hoisted(() => ({ rpc: vi.fn(), revision: 1, online: true }))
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
