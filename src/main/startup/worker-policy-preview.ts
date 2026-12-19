import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { workerPolicyPreviewCommit } from '../../shared/app-lifecycle/identity/worker-policy-preview'

export function configurePreviewProfile(
  app: {
    isPackaged: boolean
    getVersion(): string
    commandLine: { hasSwitch(name: string): boolean }
    getPath(name: 'appData' | 'userData'): string
    setPath(name: 'userData' | 'sessionData' | 'home', path: string): void
  },
  env: NodeJS.ProcessEnv = process.env
): void {
  const preview = app.isPackaged && workerPolicyPreviewCommit(app.getVersion())
  if (!preview) {
    return
  }
  const appData = app.getPath('appData')
  const root = app.commandLine.hasSwitch('user-data-dir')
    ? app.getPath('userData')
    : join(appData, `orca-policy-${preview.slice(0, 12)}`)
  const regular = join(appData, 'orca')
  const path = relative(
    existsSync(regular) ? realpathSync(regular) : regular,
    existsSync(root) ? realpathSync(root) : root
  )
  if (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)) {
    throw new Error('The R8 preview cannot use the regular Orca profile.')
  }
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  app.setPath('userData', root)
  app.setPath('sessionData', root)
  app.setPath('home', home)
  env.ORCA_USER_DATA_PATH = root
  env.HOME = home
  if (process.platform === 'win32') {
    env.USERPROFILE = home
  }
  env.CODEX_HOME = join(home, '.codex')
  env.CLAUDE_CONFIG_DIR = join(home, '.claude')
  env.XDG_CONFIG_HOME = join(home, '.config')
  env.XDG_DATA_HOME = join(home, '.local', 'share')
  env.XDG_STATE_HOME = join(home, '.local', 'state')
  env.XDG_CACHE_HOME = join(home, '.cache')
  for (const name of [
    'ORCA_PAIRING_CODE',
    'ORCA_REMOTE_PAIRING',
    'ORCA_ENVIRONMENT',
    'ORCA_CLI_COMMAND',
    'ORCA_CLI_BIN_DIR',
    'ORCA_AGENT_SESSION_ID',
    'ORCA_AGENT_SESSION_SPAWN_TOKEN',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN'
  ]) {
    delete env[name]
  }
}
