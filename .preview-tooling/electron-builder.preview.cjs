'use strict'

const { existsSync, lstatSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')
const identity = require('./preview-identity.cjs')
const hooks = require('./preview-builder-hooks.cjs')

const repoRoot = resolve(__dirname, '..')
const version = process.env.ORCA_PREVIEW_VERSION || identity.VERSION
identity.assertPreviewVersion(version, identity.BASELINE_VERSION)
if (version !== identity.VERSION) {
  throw new Error(`Preview builder is pinned to ${identity.VERSION}, got ${version}`)
}
const commit = identity.assertCommit(process.env.ORCA_BUILD_COMMIT || '')

let windowsRuntimeResources = []
if (existsSync(join(repoRoot, 'node_modules', '@vscode', 'windows-process-tree', 'package.json'))) {
  const { createPackagedRuntimeNodeModuleResources } = require('../config/packaged-runtime-node-modules.cjs')
  windowsRuntimeResources = createPackagedRuntimeNodeModuleResources('win32')
}

const bundledRipgrepResources = [
  {
    from: 'node_modules/@vscode/ripgrep-universal/bin',
    to: 'ripgrep',
    filter: [
      'linux-x64/**',
      'linux-arm64/**',
      'darwin-x64/**',
      'darwin-arm64/**',
      'win32-x64/**',
      'win32-arm64/**'
    ]
  },
  {
    from: 'resources/licenses/ripgrep',
    to: 'ripgrep/licenses'
  }
]

const commonExtraResources = [
  {
    from: 'native/journal-file-lock/.build/x64',
    to: 'bin',
    filter: ['journal-file-lock', 'journal-file-lock.exe']
  },
  { from: 'out/relay', to: 'relay' },
  ...bundledRipgrepResources,
  { from: 'resources/plugins/launch', to: 'plugins/launch' },
  {
    from: 'resources/plugins',
    to: 'plugins',
    filter: ['declarative/*.d.ts', 'types/*.d.ts']
  },
  { from: 'resources/skills', to: 'skills' },
  { from: 'node_modules/agent-browser/skills/agent-browser', to: 'skills/agent-browser' },
  { from: 'node_modules/agent-browser/skill-data', to: 'skill-data' },
  { from: 'resources/native-chat-visuals', to: 'native-chat-visuals' },
  {
    from: 'src/shared/text/emojibase-en-shortcodes.json',
    to: 'node_modules/emojibase-data/en/shortcodes/emojibase.json'
  }
]

function verifyPreparedInputs() {
  const rootPackage = JSON.parse(require('node:fs').readFileSync(join(repoRoot, 'package.json'), 'utf8'))
  if (rootPackage.name !== identity.PACKAGE_NAME || rootPackage.version !== version) {
    throw new Error(`Root package is not prepared: ${rootPackage.name}@${rootPackage.version}`)
  }
  const outPackage = JSON.parse(require('node:fs').readFileSync(join(repoRoot, 'out', 'package.json'), 'utf8'))
  if (outPackage.version !== version) {
    throw new Error(`out/package.json version mismatch: ${outPackage.version}`)
  }
  for (const marker of [
    'out/main/index.js',
    'out/main/preview-entry.cjs',
    'out/main/preview-runtime-guard.cjs',
    'out/main/preview-identity.cjs',
    'out/main/preview-import.cjs',
    'out/main/preview-folder-seed.cjs',
    'resources/preview/preview-folder-seed-preload.cjs'
  ]) {
    const path = join(repoRoot, ...marker.split('/'))
    if (!existsSync(path) || lstatSync(path).isSymbolicLink()) {
      throw new Error(`Missing or unsafe staged preview input: ${marker}`)
    }
  }
  hooks.assertNoUpdateArtifacts(join(repoRoot, 'out'))
  hooks.assertNoUpdateArtifacts(join(repoRoot, 'resources'))
}

async function beforeBuild(context) {
  if (process.env.ORCA_BUILD_COMMIT !== commit) {
    throw new Error('ORCA_BUILD_COMMIT changed after configuration loaded')
  }
  verifyPreparedInputs()
  const nativeRebuild = require('../config/scripts/desktop-distribution/runtime-verification/electron-builder-native-rebuild.cjs')
  return nativeRebuild(context)
}

async function beforePack(context) {
  if (context.electronPlatformName !== 'win32' || ![1, 'x64'].includes(context.arch)) {
    throw new Error(`Nested preview is Windows x64 only (${context.electronPlatformName}/${context.arch})`)
  }
  verifyPreparedInputs()
  const { assertNotDarkBuild } = require('../config/dark-build-switches.cjs')
  const {
    assertPackagedNativeVariantsInstalled,
    assertProcessHostOutputBuilt,
    normalizeElectronArchitecture
  } = require('../config/packaged-runtime-node-modules.cjs')
  const { assertBundledRipgrepInstalled } = require('../config/bundled-ripgrep-resources.cjs')
  const {
    MOBILE_WEB_BUNDLE_DIR,
    assertMobileWebBundleBuilt
  } = require('../config/scripts/desktop-distribution/runtime-verification/verify-packaged-mobile-web-bundle.cjs')

  assertNotDarkBuild([join(repoRoot, 'out', 'main'), MOBILE_WEB_BUNDLE_DIR])
  assertPackagedNativeVariantsInstalled('win32', context.arch)
  assertBundledRipgrepInstalled(repoRoot)
  assertProcessHostOutputBuilt()
  assertMobileWebBundleBuilt(MOBILE_WEB_BUNDLE_DIR)
  const arch = normalizeElectronArchitecture(context.arch)
  await Promise.all([
    import('../config/scripts/native-build/build-journal-file-lock.mjs').then(
      ({ buildJournalFileLock }) =>
        buildJournalFileLock(
          join(repoRoot, 'native', 'journal-file-lock', '.build', arch, 'journal-file-lock.exe'),
          arch,
          { glibcFloor: false }
        )
    ),
    import('../config/scripts/native-build/build-orca-sidecar.mjs').then(({ buildOrcaSidecar }) =>
      buildOrcaSidecar(
        join(repoRoot, 'native', 'orca-sidecar', '.build', `win32-${arch}`, 'orca-sidecar.exe'),
        arch,
        { platform: 'win32', optional: true }
      )
    ),
    import('../config/scripts/native-build/build-orca-terminal-host.mjs').then(
      ({ buildOrcaTerminalHost }) =>
        buildOrcaTerminalHost(
          join(
            repoRoot,
            'native',
            'orca-terminal-host',
            '.build',
            `win32-${arch}`,
            'orca-terminal-host.exe'
          ),
          arch,
          { platform: 'win32', optional: false }
        )
    )
  ])
}

async function afterPack(context) {
  if (context.electronPlatformName !== 'win32' || ![1, 'x64'].includes(context.arch)) {
    throw new Error(`Nested preview is Windows x64 only (${context.electronPlatformName}/${context.arch})`)
  }
  const { packageWindowsWerHelper } = require('../config/scripts/desktop-distribution/windows/package-windows-wer-helper.cjs')
  const {
    normalizeElectronArchitecture,
    prunePackagedRuntimeNodeModules,
    prunePackagedUnusedSharedFiles,
    readPackage,
    verifyPackagedMainRuntimeDeps
  } = require('../config/packaged-runtime-node-modules.cjs')
  const { copyPackagedTranscribeCpp } = require('../config/packaged-transcribe-cpp.cjs')
  const { minifyPackagedRuntimeNodeModules } = require('../config/minify-packaged-runtime-node-modules.cjs')
  const { assertNoWindowsExecutablesInRuntimeNodeModules } = require('../config/packaged-windows-only-runtime-files.cjs')
  const { verifyPackagedMainChunks } = require('../config/scripts/desktop-distribution/runtime-verification/verify-packaged-main-chunks.cjs')
  const { verifyPackagedWindowsNodePty } = require('../config/scripts/desktop-distribution/runtime-verification/verify-packaged-node-pty-job-ownership.cjs')
  const { verifyPackagedWindowsAgentHook } = require('../config/scripts/desktop-distribution/runtime-verification/verify-packaged-windows-agent-hook.cjs')
  const { assertPackagedWindowsRegistryAddon } = require('../config/scripts/native-build/windows/windows-registry-contract.cjs')
  const { verifySkillsCliRuntime } = require('../config/scripts/runtime-verification/skills-cli/verify-skills-cli-runtime.cjs')
  const { verifyPackagedDaemonEntryBoots } = require('../config/scripts/desktop-distribution/runtime-verification/verify-packaged-daemon-entry.cjs')
  const {
    verifyPackagedPluginResources,
    verifyPackagedPluginTypings
  } = require('../config/scripts/desktop-distribution/runtime-verification/verify-packaged-plugin-resources.cjs')
  const {
    assertPackagedServeSelectionEntry,
    assertPackagedWebClient
  } = require('../config/scripts/desktop-distribution/runtime-verification/verify-packaged-serve-payload.cjs')
  const { finalizePackagedRipgrep } = require('../config/bundled-ripgrep-resources.cjs')

  const resourcesDir = join(context.appOutDir, 'resources')
  if (!existsSync(resourcesDir)) {
    throw new Error(`Missing packaged resources directory: ${resourcesDir}`)
  }
  packageWindowsWerHelper(context.appOutDir, identity.EXECUTABLE_NAME)
  hooks.stampUnpackedPackageVersion(resourcesDir, version)
  copyPackagedTranscribeCpp(
    readPackage,
    resourcesDir,
    'win32',
    normalizeElectronArchitecture(context.arch)
  )
  prunePackagedRuntimeNodeModules(resourcesDir, 'win32', context.arch)
  minifyPackagedRuntimeNodeModules(resourcesDir)
  prunePackagedUnusedSharedFiles(resourcesDir)
  for (const macIcon of ['app-icons/orca-watercolor-mac.png', 'icon-dev-mac.png']) {
    rmSync(join(resourcesDir, 'app.asar.unpacked', 'resources', macIcon), { force: true })
  }
  assertNoWindowsExecutablesInRuntimeNodeModules(resourcesDir, 'win32')
  verifyPackagedMainRuntimeDeps(resourcesDir)
  verifyPackagedMainChunks(resourcesDir)
  const canExecute = process.arch === 'x64'
  verifyPackagedWindowsNodePty(resourcesDir, context.arch, { canExecuteTargetArch: canExecute })
  verifyPackagedWindowsAgentHook(resourcesDir, context.arch)
  assertPackagedWindowsRegistryAddon(resourcesDir, context.arch)
  verifySkillsCliRuntime(join(resourcesDir, 'app.asar.unpacked', 'out'), resourcesDir, {
    executeCommands: canExecute
  })
  if (canExecute) {
    verifyPackagedDaemonEntryBoots(resourcesDir)
  }
  verifyPackagedPluginResources(resourcesDir)
  verifyPackagedPluginTypings(resourcesDir)
  assertPackagedWebClient(resourcesDir)
  assertPackagedServeSelectionEntry(resourcesDir)
  finalizePackagedRipgrep(resourcesDir)
  for (const required of ['orca-terminal-host.exe', 'journal-file-lock.exe']) {
    const path = join(resourcesDir, 'bin', required)
    if (!existsSync(path)) {
      throw new Error(`Missing required packaged helper: ${path}`)
    }
  }
  hooks.assertPreviewResources(resourcesDir, { version, appOutDir: context.appOutDir })
}

module.exports = {
  appId: identity.APP_ID,
  productName: identity.PRODUCT_NAME,
  publish: null,
  copyright: 'Copyright (C) Stably AI. All rights reserved.',
  disableAsarIntegrity: true,
  forceCodeSigning: false,
  npmRebuild: true,
  directories: {
    buildResources: 'resources/build',
    output: '.build/nested-folders-preview'
  },
  files: [
    '**/*',
    '!**/.vscode/*',
    '!src{,/**/*}',
    '!out/orcad{,/**/*}',
    '!out/orcad-*{,/**/*}',
    '!out/.orcad-*{,/**/*}',
    '!out/runtimes{,/**/*}',
    '!out/node-runtime-cache{,/**/*}',
    '!config{,/**/*}',
    '!cloud{,/**/*}',
    '!.build{,/**/*}',
    '!.cache{,/**/*}',
    '!.tmp{,/**/*}',
    '!.preview-tooling{,/**/*}',
    '!.github{,/**/*}',
    '!.mcp.json',
    '!docs{,/**/*}',
    '!mobile{,/**/*}',
    '!native{,/**/*}',
    '!skills{,/**/*}',
    '!tests{,/**/*}',
    '!examples{,/**/*}',
    '!pr-evidence{,/**/*}',
    '!notes{,/**/*}',
    '!{.claude,.grok,.agents,.codex}{,/**/*}',
    '!Casks{,/**/*}',
    '!{AGENTS.md,CLAUDE.md,DEVELOPING.md,bundle-size-progress.md,ORCHESTRATION_IMPLEMENTATION_CHECKLIST.md,ORCHESTRATION_STRUCTURED_OUTPUT_DESIGN.md}',
    '!out/**/*.test.js',
    '!out/**/*.map',
    '!out/mobile-web-sourcemaps/**',
    '!out/renderer/.vite{,/**/*}',
    '!out/web{,/**/*}',
    '!out/electron-dev{,/**/*}',
    '!out/native{,/**/*}',
    '!out/packages{,/**/*}',
    '!out/e2e-native{,/**/*}',
    '!out/relay{,/**/*}',
    '!electron.vite.config.{js,ts,mjs,cjs}',
    '!{.oxlintrc.json,.oxfmtrc.json,components.json,opencode.json,orca.yaml,pnpm-workspace.yaml}',
    '!{.eslintcache,eslint.config.mjs,.prettierignore,.prettierrc.yaml,CHANGELOG.md,README.md}',
    '!{.env,.env.*,.npmrc,pnpm-lock.yaml}',
    '!tsconfig.json',
    '!resources/onboarding/feature-wall/**',
    '!resources/skills/**',
    '!resources/native-chat-visuals/**',
    '!resources/plugins/launch/**',
    '!resources/preview{,/**/*}',
    '!node_modules{,/**/*}',
    '!resources/win32{,/**/*}',
    '!resources/darwin{,/**/*}',
    '!resources/linux{,/**/*}',
    '!resources/licenses/ripgrep{,/**/*}',
    '!resources/{gremlin,opencode,claude}.webp',
    '!resources/ghostty.svg',
    '!resources/openclaude-logo.png',
    '!resources/icon-source{,/**/*}'
  ],
  asarUnpack: [
    'out/package.json',
    'out/cli/**',
    'out/shared/**',
    'out/main/worker-threads/{worker-thread-entry-path,worker-thread-spawn,worker-send-ledger}.js',
    'out/main/agent-hooks/**',
    'out/main/antigravity/**',
    'out/main/claude/**',
    'out/main/codex/**',
    'out/main/daemon/endpoint/publication/daemon-{socket-endpoint-path,private-file-modes}.js',
    'out/main/copilot/**',
    'out/main/cursor/**',
    'out/main/droid/**',
    'out/main/gemini/**',
    'out/main/gitlab/projects/project-ref-parser.js',
    'out/main/grok/**',
    'out/main/hermes/**',
    'out/main/filesystem/asar-transparent-fs.js',
    'out/main/filesystem/macos-tree-clone.js',
    'out/main/orca-profiles/profile-index-store.js',
    'out/main/persistence/profile-state/**',
    'out/main/plugins/artifacts/plugin-artifact-validation.js',
    'out/main/plugins/artifacts/plugin-content-hash.js',
    'out/main/plugins/artifacts/plugin-host-call-validation.js',
    'out/main/plugins/catalog/plugin-catalog-release-entry.js',
    'out/main/environment-doctor/environment-doctor.js',
    'out/main/environment-doctor/environment-doctor-host.js',
    'resources/plugins/declarative/*.mjs',
    'out/main/skills/bundled-skill-install/bundled-skill-local-host.js',
    'out/main/skills/bundled-skill-install/bundled-skill-installation.js',
    'out/main/startup/network-compatibility/http1-compatibility-marker.js',
    'out/main/backend/node-service-environment.js',
    'out/main/mcp-servers/agent-files/mcp-connect-bridge.js',
    'out/main/daemon-entry.js',
    'out/main/daemon-relay-entry.js',
    'out/main/session-scanner-service-entry.js',
    'out/main/wsl-transcript-fs-process-entry.js',
    'out/main/foreign-sqlite-reader-entry.js',
    'out/main/agent-identity-worker-entry.js',
    'out/main/imessage-worker-entry.js',
    'out/main/bots-db-worker-entry.js',
    'out/main/orchestration-reader-entry.js',
    'out/main/session-search-worker-entry.js',
    'out/main/journal-sql-worker-entry.js',
    'out/main/journal-sql-reader-entry.js',
    'out/main/plugin-host-entry.js',
    'out/main/browser-extension-native-host-supervisor-entry.js',
    'out/main/computer-sidecar.js',
    'out/main/parcel-watcher-process-entry.js',
    'out/main/orcad/orcad-local-serve-selection-entry.js',
    'out/main/orcad/instance-lock/orcad-stale-lock-reclaim.js',
    'out/main/orcad/profile-state/orcad-host-identity-reset.js',
    'out/main/managed-server/orcad-serve-update-runtime.js',
    'out/main/chunks/node-*.js',
    'out/main/chunks/!(*.js)',
    'out/renderer/**',
    'out/mobile-web/**',
    'resources/**'
  ],
  extraMetadata: {
    name: identity.PACKAGE_NAME,
    productName: identity.PRODUCT_NAME,
    version,
    main: './out/main/preview-entry.cjs',
    orcaPreview: {
      head: commit,
      runtimeVersion: identity.BASELINE_VERSION,
      channel: 'nested-folders-preview',
      updatesDisabled: true
    }
  },
  win: {
    executableName: identity.EXECUTABLE_NAME,
    target: ['nsis'],
    icon: 'resources/build/icon.ico',
    extraResources: [
      ...commonExtraResources,
      ...windowsRuntimeResources,
      {
        from: 'native/orca-sidecar/.build/win32-x64',
        to: 'bin',
        filter: ['orca-sidecar.exe']
      },
      {
        from: 'native/orca-terminal-host/.build/win32-x64',
        to: 'bin',
        filter: ['orca-terminal-host.exe']
      },
      { from: 'resources/win32/bin/orca.cmd', to: 'bin/orca.cmd' },
      { from: 'native/windows-cli-launcher/.build/orca.exe', to: 'bin/orca.exe' },
      {
        from: 'native/windows-cli-launcher/.build/orca-administrator-restart.exe',
        to: 'bin/orca-administrator-restart.exe'
      },
      {
        from: 'native/windows-agent-hook/.build/orca-agent-hook.exe',
        to: 'bin/orca-agent-hook.exe'
      },
      {
        from: 'node_modules/@agent-browser/cli-win32-x64-msvc/bin/agent-browser.exe',
        to: 'agent-browser-win32-x64.exe'
      },
      {
        from: 'native/computer-use-windows/runtime.ps1',
        to: 'computer-use-windows/runtime.ps1'
      },
      { from: 'resources/onboarding/feature-wall', to: 'onboarding/feature-wall' },
      { from: 'resources/preview', to: 'preview' }
    ]
  },
  nsis: {
    artifactName: `${identity.PRODUCT_NAME.replace(/ /g, '-')}-\${version}-windows-\${arch}.\${ext}`,
    oneClick: false,
    perMachine: false,
    selectPerMachineByDefault: false,
    allowElevation: false,
    allowToChangeInstallationDirectory: true,
    runAfterFinish: false,
    createDesktopShortcut: false,
    createStartMenuShortcut: true,
    shortcutName: identity.PRODUCT_NAME,
    uninstallDisplayName: identity.PRODUCT_NAME,
    deleteAppDataOnUninstall: false,
    differentialPackage: false
  },
  beforeBuild,
  beforePack,
  afterPack
}
