# Runtime worker policy

Set ORCA_WORKER_POLICY_MODE=audit and ORCA_WORKER_POLICY_FILE to an absolute, administrator-owned YAML file on the Runtime host. Restart that host. Omit the mode or set off for stock behavior. Audit logs local worker-start candidate routes or refusal reasons without changing the requested agent. Supply the normal agent and add --role build. Never put credentials or commands in this file. An invalid audit file logs a warning.

Example values only. Replace them with choices supported on the execution host.

```yaml
version: 1
limits: { runtime: 5, rootTask: 2, maxDepth: 1 }
nativeDelegation: outsideScope
roles:
  build: { agent: codex, model: gpt-5.4, effort: high, surface: chat }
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

For a disposable non-root Linux standalone server, set
`ORCA_WORKER_COORDINATOR_WORKTREE` to the exact absolute launch directory of
one native Git worktree in the server environment before starting it.
This opt-in needs enforce mode, the protected /etc/orca files described below,
the server CLI and an eligible Codex or Claude Chat role. In fresh ordinary
Codex and Claude chats in that worktree, Orca supplies role names and the
managed decision procedure through the provider's launch instructions.
No new capability is granted. Treat the instructions as guidance only.
Use a fresh chat after changes. Never treat an existing thread as refreshed.
See worker-policy-acceptance.zh.md for the natural-language tests.

For a separate manual diagnostic only, tell the coordinator the allowed roles.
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
are outside the boundary. The optional role editor is described below.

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

Worker policy validation runs on pushes to `main` and `dev/runtime-worker-policy`.
Manual dispatch is limited to those branches once the workflow exists on the
default branch. The server job uploads its smoke-tested archive. Desktop
uploads require `ORCA_POLICY_DESKTOP_ARTIFACTS=true` in repository variables.
Use the same run and full commit SHA for all three packages.

## Paired desktop route editor (experimental)

The Orchestration settings host picker targets a single standalone Linux orcad.
An authenticated paired Runtime device declaring the eligible UI capability
can read the table, validate changes and stage a 30-minute draft, subject
to the original caller checks. This declaration proves neither a desktop
nor a human. No RPC applies the draft. Only the separate administrator tool writes the policy.
Pairing and settings-write do not confer administrator status. Never grant
the Runtime or worker accounts access to that tool's privileged execution
environment. The editor requires its own opt-in, off by default.

### Prepare a dedicated test host

- Use a non-root, native Linux standalone server and a dedicated group with
  read-only access to the policy. Keep the admin account, trusted binaries,
  environment and storage separate from agent and Runtime access.
- An administrator must provision a root-owned /etc/orca directory, mode 0750,
  and two regular root-owned files with the dedicated group and mode 0640.
  Use /etc/orca/worker-policy.yaml for a valid v1 policy with 1–128 roles,
  and /etc/orca/worker-policy.id for a unique 32-character lowercase hex ID
  generated from 16 random bytes. Never clone this ID across hosts.
  No symlinks, extra hard links, writable ancestors or untrusted ACLs.
- In this server's trusted launch environment set ORCA_WORKER_ROUTE_EDITOR=enabled,
  ORCA_WORKER_POLICY_FILE=/etc/orca/worker-policy.yaml and choose the existing
  ORCA_WORKER_POLICY_MODE (audit or enforce). Restart the isolated test host.
  No client-provided paths, implicit migration or policy creation. Other paths
  remain usable by the original policy engine without this editor.
- Select the saved Linux server in Settings → Orchestration. Check its identity.
  Use Browse server workspaces, choose a server-local workspace, then
  list the selected agent's models. The same preflight as the workspace CLI
  checks the host, path and installed agent before consulting its account.
  This may start a provider listing on that server. The picker never requests
  a local client catalog. Missing or stale data allows explicit unverified
  manual input. Unlisted IDs and effort values remain unchanged until edited.
  This workspace supplies suggestions for a host-wide rule. It does not
  constrain the rule to that workspace. Check each actual launch separately.
  Add, modify or remove roles. New roles use Chat. Review changes and confirm
  submission. The UI lists requested selections. Capability checks during
  Worker admission still apply. Disabled-required still refuses every provider.
  Copy the complete JSON from the draft field to the administrator through an
  approved channel. Do not paste it into a shell as code.

### Independent Linux confirmation

This experimental administrator path has only been exercised with fixture
ownership. It requires Linux procfs and trusted root-owned ancestors. A
validated open directory holds the lock and all file operations. The tool
accepts at most 131072 draft bytes plus a newline. Review and approval
both require the explicit host-and-yaml-only scope and validate expiry.
Re-export older drafts. Neither Runtime ID nor audit/enforce mode is bound.
Restarting the service or changing mode does not cancel an exported draft
with unchanged host identity and file version. Verify the active service,
current mode and change window separately before approving. The unsigned
expiry limits the reviewed document, not the age or origin of a proposal.

Build the standalone tool as an ordinary user from a reviewed, locked checkout.

```sh
pnpm exec esbuild src/main/runtime/orchestration/policy/route-admin.ts --bundle --platform=node --format=cjs --target=node24 --outfile=out/route-admin.cjs
```

The administrator verifies the build and places it and a trusted Node 24 runtime
in administrator-controlled locations. Never execute a working tree or a
worker-supplied binary with elevated privileges. Use a clean administrator
environment, a private directory, and a bounded plain-text draft on stdin.
For example, with the approved tool under /opt/orca-admin, first review and
then separately approve the exact digest printed by the first invocation.

```sh
/opt/orca-admin/node /opt/orca-admin/route-admin.cjs < draft.json
/opt/orca-admin/node /opt/orca-admin/route-admin.cjs --approve REVIEWED_SHA256 < draft.json
```

Verify the host ID, every old and new role, mode on the host, expected file
version and change request independently. The server scopes its in-memory receipt to the submitting pairing.
The exported device hash is an untrusted claim. Exported JSON is untrusted and unsigned.
The digest binds the reviewed bytes, not the author's identity. Use the
administrator tool as the sole writer during approval. Drain work before
changes. The tool locks cooperating writers, checks the version again, uses a
same-directory replacement and verifies the result. Back up manually first.
Formatting can change and comments on replaced roles can be lost.
After an interrupted write inspect the file and confirm no writer remains
before handling any abandoned .worker-policy.lock directory.

Use Read back from server. Applied means the policy file matches the draft.
Check a fresh admission separately. Existing workers are unchanged.
Pending indicators are per device and Runtime and disappear after expiry or
server restart. Previously exported drafts remain reviewable until expiry
or a version change. After a restart verify the table directly. Use a new Run after approval.
Restart for changes to launch environment or mode. Verify a fresh admission
before relying on any change. A lost
acknowledgement requires read-back before retrying.

## Fork customization inventory

The first release baseline is `v1.4.314` (`822f479c10`). The original customization
range is `7be0654dd0..0f715ad788`. Use `git diff --name-status 7be0654dd0 0f715ad788`
for the complete original file list, including tests and generated guides.
The paths below use `policy/` for `src/main/runtime/orchestration/policy/`.

| Original commits           | Code to review on each release update                                                                                | Regression check                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `f91eeaefe3`, `ae5d27bccf` | `policy/worker-policy.ts`, `policy/admission.ts`, CLI role parsing and dispatch reservations                         | Verify YAML audit and enforcement, capacity, retries, depth and remote refusals.                                     |
| `2f72fecf7b`, `57a15466e6` | Native Chat delivery and `worker-selection-lock.ts`                                                                  | Check model and effort locks, Claude Fast mode and recovery in the admission and host option tests.                  |
| `f216c5cfe6`               | `policy/codex-thread-evidence.ts`                                                                                    | Keep the evidence prototype separate from enforcement. Missing trusted evidence must still block `disabledRequired`. |
| `9f07b3faca`, `6aeca27c7c` | `WorkerRoutes.tsx`, `WorkerRouteCatalog.tsx`, `policy/route-*.ts`                                                    | Check server catalog selection, draft expiry, stale versions and independent local approval.                         |
| `9b1c7718bc`, `45c3068f30` | Paired desktop profiles, session subscriptions and journal shutdown in test fixtures                                 | Run the paired profile, reader and host option tests. Verify both real desktops separately.                          |
| `3fbc7f21c7`, `1a634dd2ce` | `worker-policy-local-build.yml`, `worker-policy-server.sh`, `worker-policy-desktop.mjs`, preview profile and updater | Check isolation, startup, artifact upload conditions and matching source commits.                                    |
| `0f715ad788`               | `policy/coordinator.ts` and structured agent launch instructions                                                     | Check caller binding and repeat both ordinary prompts in fresh chats using `worker-policy-acceptance.zh.md`.         |

For the next update, branch from the fork's `main` into a temporary `sync/*`
branch and merge the selected official release tag. Compare the resulting
tree with that tag to review the fork's remaining changes. Recheck the CLI
guide and its bundled copy together. Preserve later fork changes made after R8.
