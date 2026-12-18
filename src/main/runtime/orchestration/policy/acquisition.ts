import type { OrchestrationDb } from '../db/orchestration-db'
import { deny, policyForHost } from './worker-policy'

/** A known worker can only acquire a fresh provider conversation under the original claim. */
export function verifyWorkerAcquisition(
  db: OrchestrationDb,
  session: string,
  epoch: string,
  record: {
    provider: string
    providerHandleChain: readonly unknown[]
    options?: Readonly<Record<string, string>>
  }
) {
  const rows = db.db
    .prepare(`SELECT w.runtime_epoch epoch, w.state, d.status,
 json_extract(w.start_options,'$.policy.digest') digest,
 json_extract(w.start_options,'$.policy.role') role
 FROM dispatch_contexts d LEFT JOIN worker_dispatches w ON w.dispatch_id=d.id
 WHERE d.assignee_orca_session_id=? LIMIT 2`)
    .all(session) as {
    epoch: string | null
    state: string | null
    status: string
    digest: string | null
    role: string | null
  }[]
  if (!rows.length) {
    return
  }
  const row = rows[0]
  const policy = policyForHost()?.policy
  const selected =
    policy && row.role && Object.hasOwn(policy.roles, row.role) && policy.roles[row.role]
  if (
    rows.length !== 1 ||
    row.epoch !== epoch ||
    row.state !== 'starting' ||
    !['pending', 'dispatched'].includes(row.status) ||
    record.providerHandleChain.length ||
    !selected ||
    policy?.digest !== row.digest ||
    selected.agent !== record.provider ||
    selected.model !== record.options?.model ||
    selected.effort !== record.options?.effort
  ) {
    deny('worker_resume_unverified')
  }
}
