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
