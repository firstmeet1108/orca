const { existsSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const base = require('./electron-builder.config.cjs')

const previewName = 'Orca Bot Groups Preview'
const commit = process.env.ORCA_BUILD_COMMIT
const version = process.env.ORCA_LOCAL_BUILD_VERSION
if (!/^[a-f0-9]{40}$/.test(commit) || !/^\d+\.\d+\.\d+-preview\.[a-f0-9]{7}$/.test(version)) {
  throw new Error('A pinned Orca commit and preview version are required')
}

module.exports = {
  ...base,
  productName: previewName,
  appId: 'world.firstmeet.orca-bot-groups-preview',
  protocols: [],
  publish: null,
  forceCodeSigning: false,
  directories: { ...base.directories, output: '.build/bot-groups-preview' },
  extraMetadata: {
    ...base.extraMetadata,
    productName: previewName,
    main: './out/main/preview-entry.cjs',
    version,
    orcaPreview: { head: commit, runtimeVersion: version.split('-')[0] }
  },
  win: { ...base.win, target: 'dir', executableName: 'Orca' },
  mac: { ...base.mac, target: 'dir', fileAssociations: [], identity: '-', notarize: false },
  afterPack: async (context) => {
    await base.afterPack(context)
    const resources = context.electronPlatformName === 'darwin'
      ? join(context.appOutDir, `${previewName}.app`, 'Contents', 'Resources')
      : join(context.appOutDir, 'resources')
    const updateConfig = join(resources, 'app-update.yml')
    if (existsSync(updateConfig)) {
      rmSync(updateConfig)
    }
  }
}
