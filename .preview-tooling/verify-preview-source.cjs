'use strict'

const { existsSync, readFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const identity = require('./preview-identity.cjs')
const { validatePatches } = require('./preview-source-patches.cjs')

function parseArgs(argv) {
  const options = { repo: process.cwd(), requireNestedFolders: false, commit: '' }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--require-nested-folders') {
      options.requireNestedFolders = true
    } else if (arg === '--repo' || arg === '--commit') {
      const value = argv[index + 1]
      if (!value) {
        throw new Error(`Missing value for ${arg}`)
      }
      if (arg === '--repo') {
        options.repo = value
      }
      if (arg === '--commit') {
        options.commit = value
      }
      index += 1
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return options
}

function readText(repoRoot, relativePath) {
  return readFileSync(join(repoRoot, ...relativePath.split('/')), 'utf8')
}

function requireMatch(errors, label, text, pattern) {
  if (!pattern.test(text)) {
    errors.push(`${label}: missing required pattern ${String(pattern)}`)
  }
}

function forbidMatch(errors, label, text, pattern) {
  const match = pattern.exec(text)
  if (match) {
    errors.push(
      `${label}: forbidden pattern ${String(pattern)} matched ${JSON.stringify(match[0])}`
    )
  }
}

function verifyBuilderConfig(errors, repoRoot, commit) {
  const configPath = join(repoRoot, '.preview-tooling', 'electron-builder.preview.cjs')
  if (!existsSync(configPath)) {
    errors.push('Missing .preview-tooling/electron-builder.preview.cjs')
    return
  }
  const text = readFileSync(configPath, 'utf8')
  forbidMatch(errors, 'builder config', text, /config[\\/]+electron-builder\.config\.cjs/)
  forbidMatch(errors, 'builder config', text, /orca-installer-hooks\.nsh/)
  forbidMatch(
    errors,
    'builder config',
    text,
    /signWindowsUninstallerViaSignPath|signtoolOptions|CSC_LINK|WIN_CSC/i
  )
  forbidMatch(errors, 'builder config', text, /stablyai[\\/]orca|github\.com[\\/]stablyai/i)
  const previousCommit = process.env.ORCA_BUILD_COMMIT
  const previousVersion = process.env.ORCA_PREVIEW_VERSION
  process.env.ORCA_BUILD_COMMIT = commit
  process.env.ORCA_PREVIEW_VERSION = identity.VERSION
  delete require.cache[require.resolve(configPath)]
  let config
  try {
    config = require(configPath)
  } catch (error) {
    errors.push(`builder config failed to load without secrets/build output: ${error.message}`)
    return
  } finally {
    if (previousCommit === undefined) {
      delete process.env.ORCA_BUILD_COMMIT
    } else {
      process.env.ORCA_BUILD_COMMIT = previousCommit
    }
    if (previousVersion === undefined) {
      delete process.env.ORCA_PREVIEW_VERSION
    } else {
      process.env.ORCA_PREVIEW_VERSION = previousVersion
    }
  }
  if (config.appId !== identity.APP_ID) {
    errors.push(`builder appId mismatch: ${config.appId}`)
  }
  if (config.productName !== identity.PRODUCT_NAME) {
    errors.push(`builder productName mismatch: ${config.productName}`)
  }
  if (config.publish !== null) {
    errors.push('builder config must explicitly set publish: null to suppress app-update.yml')
  }
  if (config.win && Object.hasOwn(config.win, 'publish')) {
    errors.push('builder config must not override win.publish')
  }
  for (const key of [
    'protocols',
    'releaseInfo',
    'mac',
    'linux',
    'dmg',
    'deb',
    'rpm',
    'appImage',
    'snap'
  ]) {
    if (Object.hasOwn(config, key)) {
      errors.push(`builder config must not declare ${key}`)
    }
  }
  if (config.forceCodeSigning !== false || config.disableAsarIntegrity !== true) {
    errors.push('builder must disable code-sign enforcement and asar integrity')
  }
  if (!config.win || config.win.executableName !== identity.EXECUTABLE_NAME) {
    errors.push('builder win.executableName mismatch')
  }
  if (JSON.stringify(config.win?.target) !== JSON.stringify(['nsis'])) {
    errors.push('builder win.target must be exactly ["nsis"]')
  }
  const nsis = config.nsis || {}
  if (Object.hasOwn(nsis, 'include')) {
    errors.push('builder nsis.include must not inherit official installer hooks')
  }
  const expectedNsis = {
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
  }
  for (const [key, value] of Object.entries(expectedNsis)) {
    if (nsis[key] !== value) {
      errors.push(
        `builder nsis.${key} must be ${JSON.stringify(value)}, got ${JSON.stringify(nsis[key])}`
      )
    }
  }
  const artifact = String(nsis.artifactName || '')
    .replace('${version}', identity.VERSION)
    .replace('${arch}', 'x64')
    .replace('${ext}', 'exe')
  if (artifact !== identity.INSTALLER_FILE) {
    errors.push(`builder artifactName resolves to ${artifact}, expected ${identity.INSTALLER_FILE}`)
  }
  const extra = Array.isArray(config.win?.extraResources) ? config.win.extraResources : []
  if (!extra.some((entry) => entry?.from === 'resources/preview' && entry?.to === 'preview')) {
    errors.push('builder win.extraResources must ship resources/preview')
  }
  if (extra.some((entry) => /orcad/i.test(JSON.stringify(entry)))) {
    errors.push('builder extraResources must not include orcad template')
  }
  const metadata = config.extraMetadata || {}
  if (
    metadata.name !== identity.PACKAGE_NAME ||
    metadata.productName !== identity.PRODUCT_NAME ||
    metadata.version !== identity.VERSION ||
    metadata.main !== './out/main/preview-entry.cjs' ||
    metadata.orcaPreview?.head !== commit ||
    metadata.orcaPreview?.updatesDisabled !== true
  ) {
    errors.push('builder extraMetadata identity/version/commit/main mismatch')
  }
  for (const requiredUnpack of [
    'out/package.json',
    'out/cli/**',
    'out/shared/**',
    'out/renderer/**',
    'out/mobile-web/**',
    'out/main/daemon-entry.js',
    'resources/**'
  ]) {
    if (!Array.isArray(config.asarUnpack) || !config.asarUnpack.includes(requiredUnpack)) {
      errors.push(`builder asarUnpack is missing ${requiredUnpack}`)
    }
  }
  for (const excluded of [
    '!.preview-tooling{,/**/*}',
    '!.github{,/**/*}',
    '!resources/preview{,/**/*}'
  ]) {
    if (!Array.isArray(config.files) || !config.files.includes(excluded)) {
      errors.push(`builder files is missing exclusion ${excluded}`)
    }
  }
  for (const hook of ['beforeBuild', 'beforePack', 'afterPack']) {
    if (typeof config[hook] !== 'function') {
      errors.push(`builder is missing ${hook} hook`)
    }
  }
}

function verifyArtifacts(errors, repoRoot, commit) {
  const entry = readText(repoRoot, '.preview-tooling/preview-entry.cjs')
  for (const pattern of [
    /assertSafePreviewProfile/,
    /sanitizePreviewEnv/,
    /importStableBots/,
    /app\.setPath\('userData'/,
    /app\.setPath\('sessionData'/,
    /app\.setAppUserModelId\(identity\.APP_ID\)/,
    /app\.setAsDefaultProtocolClient = \(\) => false/,
    /registerPreloadScript/,
    /require\('\.\/index\.js'\)/
  ]) {
    requireMatch(errors, 'preview-entry.cjs', entry, pattern)
  }
  forbidMatch(
    errors,
    'preview-entry.cjs',
    entry,
    /com\.stablyai\.orca|orbot|orca-bot-groups-preview/i
  )
  const preload = readText(repoRoot, '.preview-tooling/preview-folder-seed-preload.cjs')
  requireMatch(errors, 'preload', preload, /orca\.botSidebarFolders\.v1/)
  requireMatch(errors, 'preload', preload, /window\.localStorage\.getItem/)
  requireMatch(errors, 'preload', preload, /window\.localStorage\.setItem/)
  requireMatch(errors, 'preload', preload, /sendSync\('orca-preview-folder-seed:consume'/)
  forbidMatch(errors, 'preload', preload, /window\.api|api\.ui/)
  const hooks = readText(repoRoot, '.preview-tooling/preview-builder-hooks.cjs')
  requireMatch(errors, 'builder hooks', hooks, /assertNoUpdateArtifacts/)
  requireMatch(errors, 'builder hooks', hooks, /stampUnpackedPackageVersion/)
  requireMatch(errors, 'builder hooks', hooks, /preview-entry\.cjs/)
  const importer = readText(repoRoot, '.preview-tooling/preview-import.cjs')
  requireMatch(errors, 'preview-import.cjs', importer, /profile_state_documents/)
  requireMatch(errors, 'preview-import.cjs', importer, /writeSeedFile/)
  forbidMatch(
    errors,
    'preview-import.cjs',
    importer,
    /Cookies|Local Storage|account-session|serviceWorker/i
  )
  const patches = validatePatches(repoRoot)
  if (!patches.ok) {
    errors.push(`source patches are not applicable: ${patches.errors.join('; ')}`)
  }
  const patchText = readText(repoRoot, '.preview-tooling/preview-source-patches.cjs')
  for (const pattern of [
    /ORCA_NESTED_FOLDERS_PREVIEW/,
    /updater:getStatus/,
    /ORCA_UNINSTALL_IPC_CHANNELS/,
    /cli:getInstallStatus/,
    /OrcaNestedFoldersPreview\.exe/,
    /ORCA_DISABLE_BUN_AOT_RUNTIME/
  ]) {
    requireMatch(errors, 'source patches', patchText, pattern)
  }
  const releaseAssets = readText(repoRoot, '.preview-tooling/preview-release-assets.cjs')
  requireMatch(errors, 'release assets', releaseAssets, /SHA256SUMS\.txt/)
  requireMatch(errors, 'release assets', releaseAssets, /rootExecutables\.length !== 1/)
  const identityPath = join(repoRoot, '.preview-tooling', 'preview-identity.cjs')
  if (!existsSync(identityPath)) {
    errors.push('identity module missing')
  }
  if (identity.BASELINE_VERSION !== '1.4.316' || identity.VERSION !== '1.4.316-preview.2') {
    errors.push('identity version constants changed')
  }
  if (
    !identity.BUILD_TAG_PATTERN.test(`nested-folders-build-${commit.slice(0, 7)}-20261221120000`)
  ) {
    errors.push('build tag pattern is invalid')
  }
}

function verifyWorkflow(errors, repoRoot, commit) {
  const relativePath = '.github/workflows/nested-folders-preview.yml'
  const fullPath = join(repoRoot, ...relativePath.split('/'))
  if (!existsSync(fullPath)) {
    errors.push(`Missing workflow ${relativePath}`)
    return
  }
  const text = readFileSync(fullPath, 'utf8')
  requireMatch(
    errors,
    'workflow',
    text,
    /push:\s*\n\s+tags:\s*\n\s+- ['"]?nested-folders-build-\*['"]?/
  )
  requireMatch(errors, 'workflow', text, /permissions:\s*\n\s+contents:\s*read\b/)
  requireMatch(errors, 'workflow', text, /github\.repository == 'firstmeet1108\/orca'/)
  requireMatch(errors, 'workflow', text, /runs-on:\s*windows-2022\b/)
  requireMatch(errors, 'workflow', text, /ORCA_BACKGROUND_LAUNCH:\s*['"]?1['"]?/)
  requireMatch(errors, 'workflow', text, /NESTED_PREVIEW_VERSION:\s*['"]?1\.4\.316-preview\.2['"]?/)
  requireMatch(errors, 'workflow', text, /NESTED_PREVIEW_BASELINE:\s*['"]?1\.4\.316['"]?/)
  requireMatch(errors, 'workflow', text, /verify-preview-source\.cjs --require-nested-folders/)
  requireMatch(errors, 'workflow', text, /verify-preview-package\.cjs --mode static/)
  requireMatch(errors, 'workflow', text, /verify-preview-package\.cjs --mode runner/)
  requireMatch(errors, 'workflow', text, /SHA256SUMS\.txt/)
  for (const forbidden of [
    /\bpull_request\b/,
    /\bworkflow_dispatch\b/,
    /\bworkflow_run\b/,
    /\bschedule\b/,
    /\brelease:\s*(?:published|created|types)/,
    /\bcontents:\s*write\b/,
    /\bsecrets\./,
    /\bGH_TOKEN\b/,
    /\bGITHUB_TOKEN\b/,
    /\bCSC_LINK\b/,
    /\bCSC_KEY_PASSWORD\b/,
    /\bWIN_CSC_LINK\b/,
    /\bSIGNPATH\b/i,
    /\bmacos-[\w]+/i,
    /--mac\b/,
    /\bgh release\b/,
    /softprops\/action-gh-release/,
    /stablyai\/orca/
  ]) {
    forbidMatch(errors, 'workflow', text, forbidden)
  }
  const usesLines = [...text.matchAll(/^\s*uses:\s*(\S+)\s*$/gm)].map((match) => match[1])
  if (usesLines.length === 0) {
    errors.push('workflow has no actions/uses lines')
  }
  for (const use of usesLines) {
    if (use.startsWith('./')) {
      continue
    }
    if (!/@[0-9a-f]{40}$/.test(use)) {
      errors.push(`workflow action is not pinned to a full commit SHA: ${use}`)
    }
  }
  if (!text.includes(commit) && !/\bgithub\.sha\b/.test(text)) {
    errors.push(`workflow does not bind the build to exact commit ${commit}`)
  }
  requireMatch(errors, 'workflow', text, /ORCA_BUILD_COMMIT:\s*\$\{\{\s*github\.sha\s*\}\}/)
}

function verifyNestedFeature(errors, repoRoot) {
  const required = [
    'src/renderer/src/components/bots/bot-folder-storage.ts',
    'src/renderer/src/components/bots/bot-sidebar-folders.ts',
    'src/renderer/src/components/bots/bot-folder-preference.ts',
    'src/shared/bots/bot-folder-tree.ts',
    'src/shared/bots/bot-folder-mirror.ts'
  ]
  for (const file of required) {
    if (!existsSync(join(repoRoot, ...file.split('/')))) {
      errors.push(`Nested folders feature file missing: ${file}`)
    }
  }
  if (errors.length > 0) {
    return
  }
  const storage = readText(repoRoot, required[0])
  const preference = readText(repoRoot, required[2])
  const tree = readText(repoRoot, required[3])
  const sidebar = readText(repoRoot, required[1])
  requireMatch(
    errors,
    'feature canonical storage',
    `${storage}\n${preference}`,
    /orca\.botSidebarFolders\.v1/
  )
  requireMatch(errors, 'feature canonical storage', storage, /localStorage\.getItem\(key\)/)
  requireMatch(
    errors,
    'feature canonical storage',
    storage,
    /localStorage\.setItem\(key, JSON\.stringify/
  )
  requireMatch(errors, 'feature folder keys', tree, /folder:\$\{id\}/)
  requireMatch(errors, 'feature folder tree', tree, /recoverBotFolderParents/)
  requireMatch(errors, 'feature sidebar', sidebar, /readFolderLayout/)
  const uiFiles = [
    'src/renderer/src/components/bots/BotFolderRow.tsx',
    'src/renderer/src/components/bots/BotSidebarDragFrame.tsx'
  ]
  for (const file of uiFiles) {
    if (!existsSync(join(repoRoot, ...file.split('/')))) {
      errors.push(`Nested folders UI file missing: ${file}`)
    }
  }
  if (existsSync(join(repoRoot, ...uiFiles[0].split('/')))) {
    requireMatch(errors, uiFiles[0], readText(repoRoot, uiFiles[0]), /data-bot-folder-header/)
  }
  if (existsSync(join(repoRoot, ...uiFiles[1].split('/')))) {
    requireMatch(errors, uiFiles[1], readText(repoRoot, uiFiles[1]), /data-bot-sidebar-entry/)
  }
}

function verifyPreviewSource(options) {
  const repoRoot = resolve(options.repo || process.cwd())
  const commit =
    options.commit ||
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()
  identity.assertCommit(commit)
  const errors = []
  verifyBuilderConfig(errors, repoRoot, commit)
  verifyArtifacts(errors, repoRoot, commit)
  verifyWorkflow(errors, repoRoot, commit)
  if (options.requireNestedFolders) {
    verifyNestedFeature(errors, repoRoot)
  }
  return {
    ok: errors.length === 0,
    errors,
    repoRoot,
    commit,
    requireNestedFolders: options.requireNestedFolders
  }
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2))
    const result = verifyPreviewSource(args)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (!result.ok) {
      process.exitCode = 1
    }
  } catch (error) {
    process.stderr.write(`${error.stack || error.message}\n`)
    process.exitCode = 1
  }
}

module.exports = {
  parseArgs,
  verifyBuilderConfig,
  verifyPreviewSource
}
