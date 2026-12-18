# Runtime worker policy

Set ORCA_WORKER_POLICY_MODE=audit and ORCA_WORKER_POLICY_FILE to an absolute, administrator-owned YAML file on the Runtime host. Restart that host. Omit the mode or set off for stock behavior. Audit logs local worker-start candidate routes or refusal reasons without changing the requested agent. Supply the normal agent and add --role build. Never put credentials or commands in this file. An invalid audit file logs a warning.

Example values only. Replace them with choices supported on the execution host.

```yaml
version: 1
limits: {runtime: 5, rootTask: 2, maxDepth: 1}
nativeDelegation: outsideScope
roles:
  build: {agent: codex, model: gpt-5.4, effort: high, surface: chat}
```

## Enforce on one trusted Runtime

Drain earlier work first. Close old paired work on its owner. Set
`ORCA_WORKER_POLICY_MODE=enforce` in the Runtime host environment with the
same absolute file setting. Keep that file outside all workspaces and
unwritable by workers. Only the host operator should control the profile,
environment, configuration and database. Change policy between runs.
The file is checked again at reservation. Changing a file does not revoke
an already admitted assignment. To roll back, settle work and restart
with the mode off. No database migration is required.

Tell the coordinator which roles it may request and that managed mode is on.
Use an authorized local Codex or Claude structured chat. Enable Native Chat
for the worker and select an existing local workspace. Create one root task
and child tasks with --parent. Use the session's Orca CLI, for example

```text
orca orchestration worker-start --task <child-id> --role build --worktree current --environment local
```

Keep the same request ID for uncertain delivery. For an actual retry after
failure use --retry-of with the same task and role and a fresh request.
Do not use a reserved task again while the prior outcome is unknown.
Missing roles, conflicting selections, unverified catalogs, terminal fallback,
reused sessions, direct assignment, automatic follow-ups and remote starts
are refused. A refusal never authorizes a different launch. Read-only
inspection and existing lifecycle operations remain subject to upstream access.

Limits count logical Worker Dispatches in one orchestration database. The
first worker is depth one. Optional limits.run caps all roots in one Run.
Original host depth and permission constraints still apply. The root comes
from stored task ancestry, not user intent. Distinct roots are distinct
budgets. Starting, ready, stopping, unknown outcomes and open Dispatches
hold capacity across restarts. Resolve uncertainty using upstream status,
stop and reconciliation. Explicit abandonment relinquishes logical ownership
without proving process exit. No waiting queue or preemption is added.

The explicit outsideScope setting leaves vendor delegation uncontrolled.
disabledRequired rejects all current providers because no trusted per-session
disable attestation is available. DeepSeek Harness is audit-only. Codex,
Claude and Antigravity require an exact recent model and effort listing and
matching session options. This verifies host selection, not provider-side
inference. Do not treat these limits as process, account or credential
isolation. Manual shells, unrelated chats, other profiles and remote runtimes
are outside the boundary. No UI is added.

## Active worker changes and recovery

An accepted managed assignment marks the new session ID in the orchestration
database before chat creation. Until binding succeeds, acquisition is refused.
After a restart an unbound marked start remains unknown until closure can be
verified. Check the dispatch and retained session before manual reconciliation.
Do not delete records to recover capacity.

The Native Chat host locks model and effort picks, target changes and
conflicting launch or message selections while the managed assignment is
active. It checks the record before sending the brief and the execution
options at adapter dispatch. A conflicting provider report blocks subsequent
delivery. This cannot undo an in-flight turn or detect an unreported change.

The nonpublishing CI workflow runs on pushes to dev/runtime-worker-policy
and on manual dispatch for that same branch. GitHub requires the workflow
to be available on the default branch to offer manual dispatch.
