// Only the unsigned CI desktop has this full commit suffix.
export function workerPolicyPreviewCommit(version: string | undefined): string | undefined {
  return /^\d+\.\d+\.\d+-workerpolicy\.g([a-f0-9]{40})$/.exec(version ?? '')?.[1]
}

export function isWorkerPolicyPreview(): boolean {
  return (
    typeof process !== 'undefined' && !!workerPolicyPreviewCommit(process.env?.ORCA_APP_VERSION)
  )
}
