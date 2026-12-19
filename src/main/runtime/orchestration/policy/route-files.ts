import { openSync, closeSync, readSync, fstatSync, constants, lstatSync } from 'node:fs'
import { join } from 'node:path'

export function readBounded(fd: number, limit: number) {
  const buffer = Buffer.alloc(limit + 1)
  let offset = 0
  while (offset <= limit) {
    const n = readSync(fd, buffer, offset, buffer.length - offset, null)
    if (n === 0) {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        buffer.subarray(0, offset)
      )
    }
    offset += n
  }
  throw new Error('Input exceeds byte limit')
}

// Linux only. Keep the validated directory open across lock, rename and read-back.
// /proc/self/fd is required. Never fall back to unanchored writes.
export function withRouteDirectory<T>(
  path: string,
  owner: number,
  run: (root: string, fd: number) => T
): T {
  if (process.platform !== 'linux') {
    throw new Error('Linux required')
  }
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_DIRECTORY | constants.O_RDONLY)
  try {
    const stat = fstatSync(fd)
    if (!stat.isDirectory() || stat.uid !== owner || stat.mode & 0o022) {
      throw new Error('Unsafe policy directory')
    }
    const root = `/proc/self/fd/${fd}`
    const link = lstatSync(root)
    if (!link.isSymbolicLink()) {
      throw new Error('Missing directory handle')
    }
    return run(root, fd)
  } finally {
    closeSync(fd)
  }
}

export function readRouteFile(
  root: string,
  name: 'worker-policy.id' | 'worker-policy.yaml',
  owner: number
) {
  const fd = openSync(
    join(root, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY
  )
  try {
    const info = fstatSync(fd, { bigint: true })
    const mode = Number(info.mode) & 0o7777
    const limit = name === 'worker-policy.id' ? 128 : 65536
    if (
      !info.isFile() ||
      info.uid !== BigInt(owner) ||
      info.nlink !== 1n ||
      ![0o640, 0o600].includes(mode) ||
      info.size > BigInt(limit)
    ) {
      throw new Error(
        'Policy and identity must be administrator-owned regular files (0640 or 0600)'
      )
    }
    const source = readBounded(fd, limit)
    const after = fstatSync(fd, { bigint: true })
    if (after.ctimeNs !== info.ctimeNs || after.size !== info.size || after.nlink !== 1n) {
      throw new Error('Policy changed during read')
    }
    return { source, info }
  } finally {
    closeSync(fd)
  }
}
