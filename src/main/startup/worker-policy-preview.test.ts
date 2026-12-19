import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { configurePreviewProfile } from './worker-policy-preview'

const version = '1.4.314-workerpolicy.g0123456789012345678901234567890123456789'

function desktop(appData: string, profile?: string) {
  const paths = {
    appData,
    userData: profile ?? join(appData, 'orca'),
    home: appData,
    sessionData: join(appData, 'orca')
  }
  return {
    paths,
    isPackaged: true,
    getVersion: () => version,
    getPath: (name: keyof typeof paths) => paths[name],
    setPath: (name: keyof typeof paths, path: string) => {
      paths[name] = path
    },
    commandLine: { hasSwitch: () => profile !== undefined }
  }
}

it('keeps preview session storage and agent homes out of the existing desktop profile', ({
  onTestFinished
}) => {
  const base = mkdtempSync(join(tmpdir(), 'orca-r8-profile-'))
  onTestFinished(() => rmSync(base, { recursive: true, force: true }))
  const app = desktop(base)
  const env: NodeJS.ProcessEnv = {
    HOME: base,
    ORCA_USER_DATA_PATH: app.paths.userData,
    ORCA_PAIRING_CODE: 'other'
  }
  configurePreviewProfile(app, env)
  const root = join(base, 'orca-policy-012345678901')
  expect(app.paths).toEqual({
    appData: base,
    userData: root,
    sessionData: root,
    home: join(root, 'home')
  })
  expect(env.ORCA_USER_DATA_PATH).toBe(root)
  expect(env.CODEX_HOME).toBe(join(root, 'home', '.codex'))
  expect(env.CLAUDE_CONFIG_DIR).toBe(join(root, 'home', '.claude'))
  expect(env.ORCA_PAIRING_CODE).toBeUndefined()
  expect(existsSync(join(base, 'orca'))).toBe(false)
  const custom = desktop(base, join(base, 'custom'))
  configurePreviewProfile(custom, {})
  expect(custom.paths.home).toBe(join(base, 'custom', 'home'))
  expect(() => configurePreviewProfile(desktop(base, join(base, 'orca')), {})).toThrow(
    /regular Orca profile/
  )
})

it('leaves regular builds and incomplete preview versions alone', () => {
  for (const candidate of ['1.4.314', version.slice(0, -1), version]) {
    const app = desktop('base')
    const env = { HOME: 'original' }
    configurePreviewProfile(
      { ...app, isPackaged: candidate !== version, getVersion: () => candidate },
      env
    )
    expect(app.paths.userData).toBe(join('base', 'orca'))
    expect(env).toEqual({ HOME: 'original' })
  }
})
