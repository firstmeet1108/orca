const { rmSync, writeFileSync } = require('node:fs')
const Module = require('node:module')
const { join } = require('node:path')

const compileCachePath = require.resolve('./scripts/generate-node-compile-cache.cjs')
const compileCacheModule = new Module(compileCachePath)
compileCacheModule.filename = compileCachePath
compileCacheModule.loaded = true
compileCacheModule.exports = {
  generateNodeCompileCache: async ({ resourcesDir }) => {
    rmSync(join(resourcesDir, 'node-compile-cache'), { recursive: true, force: true })
    console.log('[generate-node-compile-cache] skipped for preview build')
    return { skipped: true }
  }
}
require.cache[compileCachePath] = compileCacheModule

const base = require('./electron-builder.config.cjs')

const previewName = 'Orca Bot Groups Preview'
const commit = process.env.ORCA_BUILD_COMMIT
const version = process.env.ORCA_LOCAL_BUILD_VERSION
const teamId = process.platform === 'darwin' && process.env.CSC_LINK
  ? process.env.APPLE_TEAM_ID
  : null
if (!/^[a-f0-9]{40}$/.test(commit) || !/^\d+\.\d+\.\d+-preview\.(?:0|[1-9]\d*)$/.test(version)) {
  throw new Error('A pinned Orca commit and preview version are required')
}
if (process.platform === 'darwin' && process.env.CSC_LINK && !/^[A-Z0-9]{10}$/.test(teamId)) {
  throw new Error('APPLE_TEAM_ID is required when signing a preview for native macOS updates')
}
const nativeUpdate = process.platform === 'win32' || Boolean(teamId)
const testFeed = process.env.ORCA_PREVIEW_PACKAGE_TEST_FEED === '1'

module.exports = {
  ...base,
  productName: previewName,
  appId: 'world.firstmeet.orca-bot-groups-preview',
  protocols: [],
  publish: null,
  forceCodeSigning: Boolean(teamId),
  directories: {
    ...base.directories,
    output: testFeed ? '.build/bot-groups-preview-test' : '.build/bot-groups-preview'
  },
  extraMetadata: {
    ...base.extraMetadata,
    name: 'orca-bot-groups-preview',
    productName: previewName,
    main: './out/main/preview-entry.cjs',
    version,
    orcaPreview: {
      head: commit,
      runtimeVersion: version.split('-')[0],
      updateMode: nativeUpdate ? 'native' : 'archive',
      ...(teamId && { teamId }),
      ...(testFeed && { testFeed })
    }
  },
  win: {
    ...base.win,
    target: 'nsis',
    executableName: 'OrcaBotGroupsPreview',
    signtoolOptions: undefined
  },
  nsis: {
    artifactName: 'Orca-Bot-Groups-Preview-${version}-windows-${arch}.${ext}',
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    deleteAppDataOnUninstall: false
  },
  mac: {
    ...base.mac,
    target: 'dir',
    fileAssociations: [],
    identity: teamId ? undefined : '-',
    hardenedRuntime: Boolean(teamId),
    notarize: Boolean(teamId && process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD)
  },
  afterPack: async (context) => {
    await base.afterPack(context)
    const resources = context.electronPlatformName === 'darwin'
      ? join(context.appOutDir, `${previewName}.app`, 'Contents', 'Resources')
      : join(context.appOutDir, 'resources')
    if (nativeUpdate) {
      writeFileSync(
        join(resources, 'app-update.yml'),
        'updaterCacheDirName: orca-bot-groups-preview-updater\n'
      )
    }
  }
}
