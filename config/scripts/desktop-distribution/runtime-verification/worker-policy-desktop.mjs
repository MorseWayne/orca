import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extractFile } from '@electron/asar'
import { _electron } from 'playwright-core'

export function verifyDesktop(dir, version) {
  const resources = join(dir, 'resources')
  const metadata = JSON.parse(extractFile(join(resources, 'app.asar'), 'package.json').toString())
  assert.equal(metadata.version, version)
  assert.equal(metadata.productName, 'Orca R8')
  assert(!existsSync(join(resources, 'app-update.yml')), 'Unexpected update feed')
  const assets = join(resources, 'app.asar.unpacked/out/renderer/assets')
  assert(
    readdirSync(assets).some(
      (file) =>
        file.endsWith('.js') && readFileSync(join(assets, file)).includes('Administrator draft')
    ),
    'Missing route editor'
  )
}

async function smoke() {
  const sha = process.env.GITHUB_SHA
  assert.match(sha ?? '', /^[a-f0-9]{40}$/)
  const version = `${JSON.parse(readFileSync('package.json', 'utf8')).version}-workerpolicy.g${sha}`
  assert.equal(process.env.ORCA_LOCAL_BUILD_VERSION, version)
  assert.equal(process.arch, 'x64')
  assert(['win32', 'linux'].includes(process.platform))
  const win = process.platform === 'win32'
  const tar = win ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
  const folder = win ? 'win-unpacked' : 'linux-unpacked'
  const file = `orca-desktop-${win ? 'windows' : 'linux'}-x64.tar.gz`
  const out = resolve('out/worker-policy-desktop')
  mkdirSync(out)
  const archive = join(out, file)
  const temp = mkdtempSync(join(tmpdir(), 'orca-preview-'))
  try {
    // Never archive anything that a running desktop has written.
    for (const [key, value] of Object.entries({ SOURCE_COMMIT: sha, VERSION: version })) {
      writeFileSync(join('dist', folder, key), `${value}\n`, { flag: 'wx' })
    }
    execFileSync(tar, ['-czf', archive, '-C', 'dist', folder], { timeout: 240000 })
    const hash = createHash('sha256')
    for await (const data of createReadStream(archive)) {
      hash.update(data)
    }
    writeFileSync(`${archive}.sha256`, `${hash.digest('hex')}  ${file}\n`)
    execFileSync(tar, ['-xzf', archive, '-C', temp], { timeout: 120000 })
    const dir = join(temp, folder)
    assert.equal(readFileSync(join(dir, 'SOURCE_COMMIT'), 'utf8').trim(), sha)
    assert.equal(readFileSync(join(dir, 'VERSION'), 'utf8').trim(), version)
    verifyDesktop(dir, version)
    const executablePath = join(dir, win ? 'Orca-R8.exe' : 'orca-ide')
    assert(existsSync(executablePath))
    if (win) {
      assert(!existsSync(join(dir, 'Orca.exe')))
      assert(existsSync(join(dir, 'Orca-R8_wer.dll')))
    }
    const profile = join(temp, 'profile')
    mkdirSync(profile)
    const env = {
      HOME: temp,
      USERPROFILE: temp,
      APPDATA: temp,
      LOCALAPPDATA: temp,
      XDG_CONFIG_HOME: temp,
      TMPDIR: temp,
      TEMP: temp,
      TMP: temp,
      ORCA_BACKGROUND_LAUNCH: '1'
    }
    for (const name of [
      'PATH',
      'SystemRoot',
      'WINDIR',
      'COMSPEC',
      'PATHEXT',
      'DISPLAY',
      'XAUTHORITY',
      'LANG',
      'SHELL'
    ]) {
      if (process.env[name]) {
        env[name] = process.env[name]
      }
    }
    execFileSync(
      process.execPath,
      [
        resolve('config/scripts/desktop-distribution/runtime-verification/smoke-packaged-cli.mjs'),
        `--app-dir=${dir}`
      ],
      { env: { ...env, ORCA_USER_DATA_PATH: join(temp, 'cli-profile') }, timeout: 150000 }
    )
    const guide = execFileSync(
      join(dir, 'resources', 'bin', win ? 'orca.exe' : 'orca-ide'),
      ['skills', 'get', 'orchestration'],
      {
        cwd: temp,
        env: { ...env, ORCA_USER_DATA_PATH: join(temp, 'cli-profile') },
        encoding: 'utf8',
        timeout: 30000
      }
    )
    assert.match(guide, /Managed Worker policy/)
    assert.match(guide, /--role <approved_role>/)
    const desktop = await _electron.launch({
      executablePath,
      cwd: temp,
      args: [`--user-data-dir=${profile}`],
      chromiumSandbox: true,
      env,
      timeout: 60000
    })
    try {
      const meta = await desktop.evaluate(({ app }) => ({
        version: app.getVersion(),
        name: app.getName(),
        profile: app.getPath('userData'),
        session: app.getPath('sessionData'),
        home: app.getPath('home'),
        codex: process.env.CODEX_HOME,
        claude: process.env.CLAUDE_CONFIG_DIR,
        packaged: app.isPackaged
      }))
      assert(meta.packaged)
      assert.equal(meta.version, version)
      assert.equal(meta.name, 'Orca R8')
      assert.equal(resolve(meta.profile), resolve(profile))
      assert.equal(resolve(meta.session), resolve(profile))
      assert.equal(resolve(meta.home), resolve(profile, 'home'))
      assert.equal(meta.codex, join(meta.home, '.codex'))
      assert.equal(meta.claude, join(meta.home, '.claude'))
      const window = await desktop.firstWindow({ timeout: 45000 })
      await window.locator('#root > *').first().waitFor({ state: 'attached', timeout: 45000 })
      await window.locator('#root button:visible').first().waitFor({ timeout: 45000 })
      console.log('Verified extracted desktop, CLI and renderer startup', version)
    } finally {
      await desktop.close()
    }
  } finally {
    rmSync(temp, { force: true, recursive: true, maxRetries: 5, retryDelay: 250 })
  }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  await smoke()
}
