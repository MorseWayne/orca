import { join } from 'node:path'

// Only the unsigned CI preview has this full commit suffix.
export function workerPolicyPreviewCommit(version: string): string | undefined {
  return /^\d+\.\d+\.\d+-workerpolicy\.g([a-f0-9]{40})$/.exec(version)?.[1]
}

export function configurePreviewProfile(app: {
  isPackaged: boolean
  getVersion(): string
  commandLine: { hasSwitch(name: string): boolean }
  getPath(name: 'appData'): string
  setPath(name: 'userData', path: string): void
}): void {
  const preview = app.isPackaged && workerPolicyPreviewCommit(app.getVersion())
  if (preview && !app.commandLine.hasSwitch('user-data-dir')) {
    app.setPath('userData', join(app.getPath('appData'), `orca-policy-${preview.slice(0, 12)}`))
  }
}
