import { withRouteDirectory, readRouteFile } from './route-files'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  openSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  lstatSync,
  fsyncSync,
  fchmodSync,
  fchownSync,
  mkdirSync,
  rmdirSync
} from 'node:fs'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import {
  roleRows,
  type RoleRow
} from '../../../../shared/rpc-contract/client-ui/worker-route-params'
import { checkAgentLaunchModelPreferences } from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { parseWorkerPolicy } from './worker-policy'

export const policyDirectory = '/etc/orca'
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const draft = z.strictObject({
  hostId: z.string().regex(/^[a-f0-9]{32}$/),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  device: z.string().regex(/^[a-f0-9]{64}$/),
  rows: roleRows,
  scope: z.literal('host-and-yaml-only'),
  expires: z.number().int().positive()
})
export function secureDirectory(path: string, owner: number) {
  const dir = lstatSync(path)
  if (!dir.isDirectory() || dir.uid !== owner || dir.mode & 0o022) {
    throw new Error('Unsafe policy directory')
  }
}
export function readRoutes(directory: string, owner: number) {
  return withRouteDirectory(directory, owner, (root) => readPinned(root, owner))
}
function readPinned(directory: string, owner: number) {
  const path = join(directory, 'worker-policy.yaml')
  const hostId = readRouteFile(directory, 'worker-policy.id', owner).source.trim()
  if (!/^[a-f0-9]{32}$/.test(hostId)) {
    throw new Error('Invalid policy host identity')
  }
  const { source, info } = readRouteFile(directory, 'worker-policy.yaml', owner)
  const policy = parseWorkerPolicy(source)
  const version = hash([hostId, info.ino, info.ctimeNs, policy.digest].join('/'))
  const rows = roleRows.parse(
    Object.entries(policy.roles).map(([role, choice]) => ({ role, ...choice }))
  )
  return {
    hostId,
    version,
    rows,
    source,
    policy,
    path,
    gid: Number(info.gid),
    mode: Number(info.mode) & 0o640
  }
}
type State = ReturnType<typeof readRoutes>
function replaceRows(state: State, rows: RoleRow[]) {
  const roles = Object.fromEntries(
    roleRows.parse(rows).map(({ role, ...choice }) => {
      if (choice.surface !== (state.policy.roles[role]?.surface ?? 'chat')) {
        throw new Error('Only Chat roles can be added. Existing surfaces are locked.')
      }
      const result = checkAgentLaunchModelPreferences(choice)
      if ('refusal' in result) {
        throw new Error(`${role}: ${result.refusal.message}`)
      }
      return [role, choice]
    })
  )
  if (Object.keys(roles).length !== rows.length) {
    throw new Error('Duplicate role')
  }
  const doc = parseDocument(state.source)
  doc.set('roles', roles)
  const source = doc.toString({ lineWidth: 0 })
  const next = parseWorkerPolicy(source)
  if (
    JSON.stringify(next.limits) !== JSON.stringify(state.policy.limits) ||
    next.nativeDelegation !== state.policy.nativeDelegation ||
    JSON.stringify(next.roles) !== JSON.stringify(roles)
  ) {
    throw new Error('Policy round-trip failed')
  }
  return source
}
export function propose(state: State, version: string, rows: RoleRow[], device: string) {
  if (state.version !== version) {
    throw new Error('Policy changed. Reload before editing.')
  }
  const source = replaceRows(state, rows)
  if (JSON.stringify(rows) === JSON.stringify(state.rows)) {
    throw new Error('No route changes')
  }
  const expires = Date.now() + 1800000
  const document = JSON.stringify(
    draft.parse({
      hostId: state.hostId,
      version,
      scope: 'host-and-yaml-only',
      device: hash(device),
      rows,
      expires
    })
  )
  return {
    document,
    digest: hash(document),
    expected: hash(source),
    expires
  }
}

// Only the standalone, locally authenticated administrator tool calls this.
// Neither directory nor owner is a field in the draft or the RPC contract.
export function reviewLocal(directory: string, owner: number, document: string, approved?: string) {
  if (Buffer.byteLength(document) > 131072) {
    throw new Error('Draft too large')
  }
  const request = draft.parse(JSON.parse(document))
  if (JSON.stringify(request) !== document) {
    throw new Error('Noncanonical draft')
  }
  return withRouteDirectory(directory, owner, (root, dirFd) =>
    approvePinned(root, dirFd, owner, document, request, approved)
  )
}
function approvePinned(
  directory: string,
  dirFd: number,
  owner: number,
  document: string,
  request: z.infer<typeof draft>,
  approved?: string
) {
  const lock = join(directory, '.worker-policy.lock')
  if (approved !== undefined) {
    try {
      mkdirSync(lock, { mode: 0o700 })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        throw new Error(
          'Policy locked. Check for a running writer or an abandoned .worker-policy.lock before retrying.'
        )
      }
      throw error
    }
  }
  try {
    const state = readPinned(directory, owner)
    if (
      request.hostId !== state.hostId ||
      request.version !== state.version ||
      request.expires <= Date.now()
    ) {
      throw new Error('Wrong host, stale policy or expired draft')
    }
    if (request.expires > Date.now() + 1800000) {
      throw new Error('Invalid expiry')
    }
    const source = replaceRows(state, request.rows)
    const digest = hash(document)
    const summary = {
      scope: request.scope,
      version: request.version,
      notice: 'Runtime and mode are not bound. Verify current mode and service separately.',
      expires: new Date(request.expires).toISOString(),
      digest,
      hostId: state.hostId,
      device: request.device,
      before: state.rows,
      after: request.rows,
      nativeDelegation: state.policy.nativeDelegation
    }
    if (approved === undefined) {
      return { ...summary, applied: false }
    }
    if (approved !== digest) {
      throw new Error('Approval digest mismatch')
    }
    const tmp = join(directory, randomUUID())
    const fd = openSync(
      tmp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    )
    let installed = false
    try {
      try {
        writeFileSync(fd, source)
        fchownSync(fd, owner, state.gid)
        fchmodSync(fd, state.mode)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      if (readPinned(directory, owner).version !== state.version) {
        throw new Error('Policy changed')
      }
      if (request.expires <= Date.now()) {
        throw new Error('Draft expired before replacement')
      }
      renameSync(tmp, state.path)
      installed = true
      fsyncSync(dirFd)
      if (readPinned(directory, owner).source !== source) {
        throw new Error('Read-back mismatch')
      }
      return { ...summary, applied: true }
    } finally {
      if (!installed) {
        unlinkSync(tmp)
      }
    }
  } finally {
    if (approved !== undefined) {
      rmdirSync(lock)
    }
  }
}
