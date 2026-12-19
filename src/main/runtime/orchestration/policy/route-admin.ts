import { readBounded } from './route-files'
import { policyDirectory, reviewLocal, secureDirectory } from './route-storage'

if (process.platform !== 'linux' || process.getuid?.() !== 0) {
  throw new Error('Linux administrator required')
}
secureDirectory('/', 0)
secureDirectory('/etc', 0)
const args = process.argv.slice(2)
if (!(
  args.length === 0 ||
  (args.length === 2 && args[0] === '--approve' && /^[0-9a-f]{64}$/.test(args[1]))
)) {
  throw new Error('Read draft from stdin. Review first, then --approve <digest>.')
}
const input = readBounded(0, 131073).trim()
console.log(JSON.stringify(reviewLocal(policyDirectory, 0, input, args[1]), null, 2))
