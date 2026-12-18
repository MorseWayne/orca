import {
  hostModelCatalogGeneration,
  subscribeHostModelCatalogForgotten
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { RouteWorkspace, RouteModelFields } from './WorkerRouteCatalog'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Input } from '../../ui/input'
import { Button } from '../../ui/button'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  routeView,
  roleRows,
  route,
  type RoleRow,
  type RouteView
} from '../../../../../shared/rpc-contract/client-ui/worker-route-params'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { useSettingsHostLabel } from '../host-scope/use-host-setting'

export function WorkerRoutes({ scope }: { scope: SettingsHostScope }) {
  const id = scope.target.kind === 'environment' ? scope.target.environmentId : null
  const label = useSettingsHostLabel(scope.target)
  const revision = useSyncExternalStore(onRuntimeEnvironmentRevisionsPublished, () =>
    id ? getRuntimeEnvironmentRevision(id) : undefined
  )
  const connected = useRuntimeHostStatusSelector(
    id,
    (entry) => !!id && isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))
  )
  if (!id || parseRelayedWslHostEnvironmentId(id)) {
    return (
      <p className="text-sm text-muted-foreground">
        Select a paired Linux server to edit worker routes.
      </p>
    )
  }
  return (
    <section className="space-y-3 rounded-lg border p-4 text-sm">
      <h3 className="font-medium">Worker routes · {label}</h3>
      {scope.available && connected && revision !== undefined ? (
        <RouteEditor key={JSON.stringify([id, revision])} id={id} revision={revision} />
      ) : (
        <p>Server offline or pairing unavailable. Reconnect to reload.</p>
      )}
    </section>
  )
}

function choice(row: RoleRow | undefined) {
  return row ? [row.agent, row.model, row.effort, row.surface].join(' · ') : '—'
}
export function changes(before: RoleRow[], after: RoleRow[]) {
  return [...new Set([...before, ...after].map((row) => row.role))].flatMap((role) => {
    const a = choice(before.find((row) => row.role === role)),
      b = choice(after.find((row) => row.role === role))
    return a === b ? [] : [`${role}: ${a} → ${b}`]
  })
}

function warning(row: RoleRow, view: RouteView) {
  if (view.nativeDelegation === 'disabledRequired') {
    return 'Blocked · native delegation unverified'
  }
  if (row.surface !== 'chat' || row.agent === 'dsh') {
    return 'Unsupported for enforcement'
  }
  return row.agent === 'antigravity'
    ? 'AGY · experimental, unverified'
    : 'Model and effort unverified until host admission'
}

export function RouteEditor({ id, revision }: { id: string; revision: number }) {
  const generation = useSyncExternalStore(subscribeHostModelCatalogForgotten, () =>
    hostModelCatalogGeneration({ kind: 'environment', environmentId: id })
  )
  const [view, setView] = useState<RouteView>()
  const [rows, setRows] = useState<RoleRow[]>([])
  const [message, setMessage] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(true)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let live = true
    setBusy(true)
    setWorkspace('')
    setView(undefined)
    setReview(false)
    setMessage('')
    void callRuntimeRpc(
      { kind: 'environment', environmentId: id },
      'settings.workerRoutes',
      undefined,
      { expectedEnvironmentPairingRevision: revision, timeoutMs: 10000, background: true }
    )
      .then((reply) => {
        if (!live) {
          return
        }
        const result = routeView.parse(reply)
        setView(result)
        setRows(result.rows)
      })
      .catch((error) => {
        if (live) {
          setMessage(`Routes unavailable or incompatible. ${String(error)}`)
        }
      })
      .finally(() => {
        if (live) {
          setBusy(false)
        }
      })
    return () => {
      live = false
    }
  }, [id, revision, retry])
  const diff = changes(view?.rows ?? [], rows)
  async function validate(submit: boolean) {
    if (!view) {
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const checked = roleRows.safeParse(rows)
      if (!checked.success) {
        throw new Error(
          checked.error.issues.map((i) => [i.path.join('.'), i.message].join(' ')).join('; ')
        )
      }
      const result = routeView.parse(
        await callRuntimeRpc(
          { kind: 'environment', environmentId: id },
          'settings.workerRouteDraft',
          { runtimeId: view.runtimeId, version: view.version, rows, submit },
          {
            expectedEnvironmentPairingRevision: revision,
            expectedEnvironmentRuntimeId: view.runtimeId,
            timeoutMs: 10000
          }
        )
      )
      if (
        result.runtimeId !== view.runtimeId ||
        result.hostId !== view.hostId ||
        result.version !== view.version ||
        result.mode !== view.mode ||
        result.nativeDelegation !== view.nativeDelegation
      ) {
        throw new Error('Server or policy changed. Reload.')
      }
      if (submit) {
        const pending = result.pending
        if (
          !pending ||
          pending.state !== 'pending' ||
          JSON.stringify(roleRows.parse(JSON.parse(pending.document).rows)) !==
            JSON.stringify(checked.data)
        ) {
          throw new Error('Draft receipt mismatch. Reload.')
        }
        setView(result)
        setRows(result.rows)
      }
      setReview(!submit)
    } catch (error) {
      setReview(false)
      setMessage(String(error))
    } finally {
      setBusy(false)
    }
  }
  function edit(i: number, patch: Partial<RoleRow>) {
    setRows(rows.map((r, n) => (i === n ? { ...r, ...patch } : r)))
    setMessage('')
  }
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {view
            ? `YAML v1 · ${view.mode} · ${view.nativeDelegation} · ${view.hostId.slice(0, 10)}`
            : 'Checking server support'}
        </span>
        <Button size="xs" variant="outline" disabled={busy} onClick={() => setRetry(retry + 1)}>
          {diff.length ? 'Discard edits and reload' : 'Read back from server'}
        </Button>
      </div>
      {message && (
        <p role="alert" className="break-words text-destructive">
          {message}
        </p>
      )}
      {view && (
        <>
          <p className="break-all text-xs text-muted-foreground">
            Runtime {view.runtimeId} · file {view.version.slice(0, 12)}. Server validation checks
            configuration only. Use a new Run after approval. Restart the service for launch
            environment or mode changes. Existing workers are unchanged.
          </p>
          {view.pending && (
            <div className="space-y-1 rounded-md bg-muted p-3" role="status">
              {view.pending.state === 'applied' ? (
                'Applied · server file matches draft. Runtime activation not verified.'
              ) : view.pending.state === 'conflict' ? (
                'Conflict · server file changed. Review again.'
              ) : (
                <>
                  <p>
                    Pending Linux administrator approval · no file change. Send this draft to your
                    administrator for local review within 30 minutes. Read back after approval.
                  </p>
                  <textarea
                    aria-label="Administrator draft"
                    readOnly
                    className="w-full rounded border bg-background p-2 font-mono text-xs"
                    onFocus={(e) => e.currentTarget.select()}
                    value={view.pending.document}
                  />
                </>
              )}
              <div className="break-all font-mono text-xs">{view.pending.digest}</div>
            </div>
          )}
          <fieldset disabled={busy || review} className="space-y-3">
            <RouteWorkspace
              server={{ id, revision, runtimeId: view.runtimeId }}
              select={setWorkspace}
            />
            {rows.map((row, i) => (
              <div key={i} className="space-y-1 border-b pb-3">
                <div className="grid grid-cols-2 items-end gap-2">
                  <label>
                    Role
                    <Input value={row.role} onChange={(e) => edit(i, { role: e.target.value })} />
                  </label>
                  <label>
                    Agent
                    <select
                      className="block h-9 w-full rounded-md border bg-background px-2"
                      value={row.agent}
                      onChange={(e) => edit(i, { agent: route.shape.agent.parse(e.target.value) })}
                    >
                      {route.shape.agent.options.map((name) => (
                        <option key={name}>{name}</option>
                      ))}
                    </select>
                  </label>
                  <RouteModelFields
                    key={JSON.stringify([row.agent, workspace, view.runtimeId, generation])}
                    row={row}
                    workspace={workspace}
                    server={{ id, revision, runtimeId: view.runtimeId }}
                    edit={(patch) => edit(i, patch)}
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <p className="break-all text-xs">
                    {row.role} → {choice(row)}
                    <br />
                    <span className="text-muted-foreground">{warning(row, view)}</span>
                  </p>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => setRows(rows.filter((_, n) => n !== i))}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            ))}
            <Button
              size="xs"
              variant="outline"
              disabled={rows.length >= 128}
              onClick={() =>
                setRows([
                  ...rows,
                  { role: '', agent: 'codex', model: '', effort: '', surface: 'chat' }
                ])
              }
            >
              Add role
            </Button>
          </fieldset>
          {review ? (
            <div className="space-y-2">
              <strong>Review draft for {view.hostId}</strong>
              {diff.map((change) => (
                <p key={change} className="break-all font-mono text-xs">
                  {change}
                </p>
              ))}
              <p>
                Submitting replaces this device’s pending view. Only a Linux administrator can apply
                the file. Drafts cover this host and YAML version only. Restarting or switching
                modes does not cancel them. Check the mode before approval within 30 minutes.
              </p>
              <Button size="sm" disabled={busy} onClick={() => void validate(true)}>
                Confirm and submit draft
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setReview(false)}>
                Back
              </Button>
            </div>
          ) : (
            <Button disabled={busy || !diff.length} size="sm" onClick={() => void validate(false)}>
              {diff.length ? 'Review unsent changes' : 'No unsent changes'}
            </Button>
          )}
        </>
      )}
    </>
  )
}
