const base = require('./electron-builder.config.cjs')
const sha = process.env.GITHUB_SHA
if (
  !/^[a-f0-9]{40}$/.test(sha) ||
  base.extraMetadata?.version !== `${require('../package.json').version}-workerpolicy.g${sha}`
) {
  throw new Error('Expected the full worker policy preview version')
}
module.exports = { ...base, publish: null }
