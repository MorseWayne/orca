import { useEffect, useState } from 'react'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RoleRow } from '../../../../../shared/rpc-contract/client-ui/worker-route-params'
import type { RuntimeWorktreeListResult } from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-model-catalog-wire'
import { finishedListingIds } from '../../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'
import { AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'

type Server = { id: string; revision: number; runtimeId: string }
const style = 'block h-9 w-full rounded-md border bg-background px-2'
class Unsupported extends Error {}
function request<T>(
  server: Server,
  method: 'worktree.list' | 'preflight.agentModels',
  params: Record<string, unknown>,
  signal: AbortSignal
) {
  return callRuntimeRpc<T>({ kind: 'environment', environmentId: server.id }, method, params, {
    expectedEnvironmentPairingRevision: server.revision,
    expectedEnvironmentRuntimeId: server.runtimeId,
    signal,
    timeoutMs: AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS,
    paramsForStatus(status) {
      if (!status || status.runtimeId !== server.runtimeId) {
        throw new Error('Host changed. Read back again.')
      }
      if (!status.capabilities?.includes(AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY)) {
        throw new Unsupported('Host lacks compatible catalog support.')
      }
      return params
    }
  })
}

function failure(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null
  if (
    error instanceof Unsupported ||
    code === 'method_not_found' ||
    code === 'capability_unsupported' ||
    code === 'incompatible_runtime'
  ) {
    return 'Unsupported · update the server or check the provider.'
  }
  return `Unavailable · ${String(error)}`
}

export function RouteWorkspace({
  server,
  select
}: {
  server: Server
  select: (id: string) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [choices, setChoices] = useState<{ id: string; path: string }[]>([])
  const [note, setNote] = useState(
    'Choose a server workspace to browse its account catalog. The route itself is host-wide.'
  )
  const { id, revision, runtimeId } = server
  useEffect(() => {
    if (!attempt) {
      return
    }
    const controller = new AbortController()
    const signal = controller.signal
    void request<RuntimeWorktreeListResult>(
      { id, revision, runtimeId },
      'worktree.list',
      { limit: 500 },
      signal
    )
      .then((result) => {
        if (signal.aborted) {
          return
        }
        if (
          !result.hostScope?.hostIds.includes('local') ||
          result.hostScope.omittedHostIds.includes('local')
        ) {
          setNote('Unknown · local workspace ownership unavailable.')
          return
        }
        const local = result.worktrees.filter(
          (w) => w.hostId === 'local' && w.id && w.path && !isFloatingWorkspaceId(w.id)
        )
        setChoices(local)
        setNote(
          local.length
            ? result.truncated
              ? 'Partial workspace list.'
              : 'Only workspaces owned by this server are shown.'
            : 'Unavailable · no verified local workspace.'
        )
      })
      .catch((error) => {
        if (!signal.aborted) {
          setNote(failure(error))
        }
      })
    return () => controller.abort()
  }, [id, revision, runtimeId, attempt])
  return (
    <div className="space-y-1">
      <Button
        size="xs"
        variant="outline"
        onClick={() => {
          select('')
          setChoices([])
          setNote('Loading server workspaces…')
          setAttempt(attempt + 1)
        }}
      >
        Browse server workspaces
      </Button>
      {choices.length > 0 && (
        <label>
          Catalog workspace
          <select className={style} defaultValue="" onChange={(e) => select(e.target.value)}>
            <option value="">Select a workspace</option>
            {choices.map((w) => (
              <option key={w.id} value={w.id}>
                {w.path}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="text-xs text-muted-foreground">{note}</p>
    </div>
  )
}

type Catalog = {
  note: string
  models: Extract<AgentSessionModelCatalogResult, { origin: 'probe' | 'live-session' }>['models']
}
export function choicesFor(result: AgentSessionModelCatalogResult): Catalog {
  const none = (note: string) => ({ note, models: [] })
  if (result.unavailable) {
    return none('Unavailable · check the provider installation and account.')
  }
  if (result.listingInProgress || result.waitExpired) {
    return none('Unknown · listing incomplete. Retry.')
  }
  if (result.origin !== 'probe' && result.origin !== 'live-session') {
    return none('Unknown · no authoritative listing.')
  }
  const age = Date.now() - result.fetchedAt
  if (!Number.isFinite(age) || age < 0 || age > 300000) {
    return none('Unknown · stale server listing.')
  }
  if (result.models?.length === 0) {
    return none('Empty · no models listed.')
  }
  const ids = finishedListingIds(result)
  if (!ids || ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length) {
    return none('Unknown · invalid or ambiguous catalog.')
  }
  return { note: `Server account · ${result.origin}. Recheck at launch.`, models: result.models }
}

function Pick({
  label,
  value,
  options,
  change
}: {
  label: string
  value: string
  options: { value: string; label?: string }[]
  change: (v: string) => void
}) {
  return (
    <label>
      {label}
      <select className={style} value={value} onChange={(e) => change(e.target.value)}>
        <option value="" disabled>
          Choose
        </option>
        {value && !options.some((item) => item.value === value) && (
          <option value={value}>{value} (unlisted)</option>
        )}
        {options.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label && item.label !== item.value ? `${item.label} · ${item.value}` : item.value}
          </option>
        ))}
      </select>
    </label>
  )
}

export function RouteModelFields({
  server,
  workspace,
  row,
  edit
}: {
  server: Server
  workspace: string
  row: RoleRow
  edit: (patch: Partial<RoleRow>) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [manual, setManual] = useState(false)
  const [catalog, setCatalog] = useState<Catalog>({
    note: 'No verified catalog selected.',
    models: []
  })
  const { id, revision, runtimeId } = server
  const agent = row.agent
  useEffect(() => {
    if (!attempt || !workspace) {
      return
    }
    const controller = new AbortController()
    const signal = controller.signal
    let expiry: ReturnType<typeof setTimeout> | undefined
    void request<AgentSessionModelCatalogResult>(
      { id, revision, runtimeId },
      'preflight.agentModels',
      { agent, worktreeId: workspace, worktreeHostId: 'local' },
      signal
    )
      .then((result) => {
        if (!signal.aborted) {
          const next = choicesFor(result)
          setCatalog(next)
          if (next.models.length && result.origin !== 'unknown') {
            expiry = setTimeout(
              () =>
                setCatalog({ models: [], note: 'Unknown · listing expired. Refresh to verify.' }),
              Math.max(1, result.fetchedAt + 300000 - Date.now())
            )
          }
        }
      })
      .catch((error) => {
        if (!signal.aborted) {
          setCatalog({ models: [], note: failure(error) })
        }
      })
    return () => {
      controller.abort()
      clearTimeout(expiry)
    }
  }, [attempt, id, revision, runtimeId, agent, workspace])
  const models = catalog.models
  const selected = models.find((model) => model.id === row.model)
  const efforts = selected?.effortsKnown === false ? [] : (selected?.efforts ?? [])
  const known =
    efforts.length > 0 &&
    efforts.every((e) => typeof e?.value === 'string' && e.value) &&
    new Set(efforts.map((e) => e.value)).size === efforts.length
  const absent = models.length === 0
  const missing = !absent && (!selected || (known && !efforts.some((e) => e.value === row.effort)))
  return (
    <>
      {absent ? (
        <label>
          Model ID
          <Input
            readOnly={!manual}
            value={row.model}
            onChange={(e) => edit({ model: e.target.value })}
          />
        </label>
      ) : (
        <Pick
          label="Model ID"
          value={row.model}
          options={models.map((m) => ({ value: m.id, label: m.label }))}
          change={(model) => edit({ model })}
        />
      )}
      {!known ? (
        <label>
          Reasoning effort
          <Input
            readOnly={!manual}
            value={row.effort}
            onChange={(e) => edit({ effort: e.target.value })}
          />
        </label>
      ) : (
        <Pick
          label="Reasoning effort"
          value={row.effort}
          options={efforts}
          change={(effort) => edit({ effort })}
        />
      )}
      <div className="col-span-2 space-y-1">
        <div className="flex flex-wrap gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={!workspace}
            onClick={() => {
              setManual(false)
              setCatalog({ note: 'Loading…', models: [] })
              setAttempt(attempt + 1)
            }}
          >
            List {agent} models
          </Button>
          {!known && (
            <Button size="xs" variant="outline" onClick={() => setManual(!manual)}>
              {manual
                ? 'End manual entry'
                : absent
                  ? 'Manual entry (unverified)'
                  : 'Enter unverified effort'}
            </Button>
          )}
        </div>
        <p role="status" className="text-xs text-muted-foreground">
          {catalog.note}{' '}
          {missing
            ? 'Current choice is unlisted. Verify before submitting.'
            : selected && !known
              ? 'Effort support unknown.'
              : ''}{' '}
          {manual && !known ? 'Manual values require host validation.' : ''}
        </p>
      </div>
    </>
  )
}
