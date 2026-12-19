const base = require('./electron-builder.config.cjs')
const sha = process.env.GITHUB_SHA
if (
  !/^[a-f0-9]{40}$/.test(sha) ||
  base.extraMetadata?.version !== `${require('../package.json').version}-workerpolicy.g${sha}`
) {
  throw new Error('Expected the full worker policy preview version')
}
module.exports = {
  ...base,
  appId: 'com.morsewayne.orca.r8',
  productName: 'Orca R8',
  protocols: [],
  extraMetadata: { ...base.extraMetadata, productName: 'Orca R8' },
  win: {
    ...base.win,
    executableName: 'Orca-R8',
    icon: 'resources/app-icons/orca-blue.png'
  },
  publish: null
}
