import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { configurePreviewProfile } from './worker-policy-preview'
it('separates packaged preview storage before recovery without overriding an explicit profile', () => {
  const setPath = vi.fn()
  const preview = '1.4.214-workerpolicy.g0123456789012345678901234567890123456789'
  const app = {
    isPackaged: true,
    getVersion: () => preview,
    getPath: () => 'base',
    commandLine: { hasSwitch: () => false },
    setPath
  }
  configurePreviewProfile({ ...app, getVersion: () => '1.4.214' })
  configurePreviewProfile({ ...app, getVersion: () => preview.slice(0, -1) })
  configurePreviewProfile({ ...app, isPackaged: false })
  configurePreviewProfile({
    ...app,
    commandLine: { hasSwitch: (name) => name === 'user-data-dir' }
  })
  expect(setPath).not.toHaveBeenCalled()
  configurePreviewProfile(app)
  expect(setPath).toHaveBeenCalledWith('userData', join('base', 'orca-policy-012345678901'))
})
