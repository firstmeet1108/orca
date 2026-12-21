'use strict'

const { existsSync, lstatSync } = require('node:fs')
const { basename, dirname, isAbsolute, join, normalize, parse, resolve } = require('node:path')
const identity = require('./preview-identity.cjs')

const FORBIDDEN_PROFILE_NAMES = new Set([
  'orca',
  'orca-dev',
  'Orca Bot Groups Preview',
  '.orca'
])

function isNestedPreview(env = process.env) {
  return env[identity.PREVIEW_ENV] === '1'
}

function samePath(left, right, platform = process.platform) {
  const a = normalize(resolve(left))
  const b = normalize(resolve(right))
  return platform === 'win32' || platform === 'darwin'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b
}

function isPathInside(parent, child, platform = process.platform) {
  const rel = require('node:path').relative(resolve(parent), resolve(child))
  const comparable = platform === 'win32' ? rel.toLowerCase() : rel
  return (
    comparable !== '' &&
    comparable !== '..' &&
    !comparable.startsWith(`..${require('node:path').sep}`) &&
    !isAbsolute(rel)
  )
}

function resolvePreviewPaths({
  platform = process.platform,
  appData,
  home,
  env = process.env
} = {}) {
  const testRoot = env[identity.TEST_APP_DATA_ENV]
  const testMode =
    env.ORCA_BACKGROUND_LAUNCH === '1' &&
    typeof testRoot === 'string' &&
    testRoot.length > 0 &&
    isAbsolute(testRoot)
  const baseAppData = appData || env.APPDATA || env.HOME
  const baseHome = home || env.USERPROFILE || env.HOME
  if (!baseAppData || !baseHome) {
    throw new Error('Cannot resolve preview paths without appData and home')
  }
  const sourceRoot = testMode ? join(testRoot, 'orca') : join(baseAppData, 'orca')
  const sourceHome = testMode ? join(testRoot, 'home') : baseHome
  const profileRoot = testMode
    ? join(testRoot, identity.PREVIEW_PROFILE_DIRECTORY)
    : join(baseAppData, identity.PREVIEW_PROFILE_DIRECTORY)
  const internalHome = join(profileRoot, 'home')
  return {
    platform,
    testMode,
    appData: baseAppData,
    profileRoot,
    userData: profileRoot,
    sessionData: join(profileRoot, 'session'),
    internalHome,
    envAppData: join(internalHome, 'AppData', 'Roaming'),
    localAppData: join(internalHome, 'AppData', 'Local'),
    tempRoot: join(profileRoot, 'tmp'),
    sourceRoot,
    sourceHome
  }
}

function assertNotSymlink(path, label) {
  if (!existsSync(path)) {
    return
  }
  const stats = lstatSync(path)
  if (stats.isSymbolicLink()) {
    throw new Error(`${label} must not be a symbolic link or junction: ${path}`)
  }
}

function assertSafePreviewProfile(paths, extraProtected = []) {
  if (!paths || typeof paths.profileRoot !== 'string' || !isAbsolute(paths.profileRoot)) {
    throw new Error('Preview profile root must be an absolute path')
  }
  const root = normalize(resolve(paths.profileRoot))
  const name = basename(root)
  if (name !== identity.PREVIEW_PROFILE_DIRECTORY) {
    throw new Error(`Preview profile root must end with ${identity.PREVIEW_PROFILE_DIRECTORY}: ${root}`)
  }
  if (FORBIDDEN_PROFILE_NAMES.has(name) || parse(root).root === root) {
    throw new Error(`Refusing unsafe preview profile root: ${root}`)
  }
  const parentName = basename(dirname(root))
  if (FORBIDDEN_PROFILE_NAMES.has(parentName)) {
    throw new Error(`Preview profile root is nested inside a protected profile: ${root}`)
  }
  if (paths.sourceRoot && samePath(root, paths.sourceRoot, paths.platform)) {
    throw new Error(`Preview profile must not equal the stable data directory: ${root}`)
  }
  if (paths.sourceHome && samePath(root, paths.sourceHome, paths.platform)) {
    throw new Error(`Preview profile must not equal the source home: ${root}`)
  }
  for (const protectedPath of [paths.sourceRoot, ...extraProtected]) {
    if (typeof protectedPath === 'string' && protectedPath && samePath(root, protectedPath, paths.platform)) {
      throw new Error(`Preview profile collides with protected path: ${root}`)
    }
  }
  let cursor = root
  while (true) {
    assertNotSymlink(cursor, 'Preview profile path')
    const parent = dirname(cursor)
    if (parent === cursor) {
      break
    }
    cursor = parent
  }
  return root
}

function sanitizePreviewEnv(env, paths) {
  const next = { ...env }
  for (const name of Object.keys(next)) {
    if (
      name.startsWith('ORCA_') &&
      !['ORCA_BACKGROUND_LAUNCH', 'ORCA_PREVIEW_DIAGNOSTICS'].includes(name)
    ) {
      delete next[name]
    }
  }
  if (env.ORCA_BACKGROUND_LAUNCH === '1') {
    next.ORCA_BACKGROUND_LAUNCH = '1'
  }
  if (env.ORCA_PREVIEW_DIAGNOSTICS === '1') {
    next.ORCA_PREVIEW_DIAGNOSTICS = '1'
  }
  if (paths.testMode) {
    next[identity.TEST_APP_DATA_ENV] = env[identity.TEST_APP_DATA_ENV]
  }
  next[identity.PREVIEW_ENV] = '1'
  next[identity.DISABLE_AOT_ENV] = '1'
  next.ORCA_USER_DATA_PATH = paths.profileRoot
  next.APPDATA = paths.envAppData
  next.LOCALAPPDATA = paths.localAppData
  next.USERPROFILE = paths.internalHome
  next.HOME = paths.internalHome
  next.XDG_CONFIG_HOME = join(paths.profileRoot, 'xdg', 'config')
  next.XDG_DATA_HOME = join(paths.profileRoot, 'xdg', 'data')
  next.XDG_CACHE_HOME = join(paths.profileRoot, 'xdg', 'cache')
  next.CODEX_HOME = join(paths.profileRoot, 'tools', 'codex')
  next.CLAUDE_CONFIG_DIR = join(paths.profileRoot, 'tools', 'claude')
  next.GH_CONFIG_DIR = join(paths.profileRoot, 'tools', 'gh')
  next.TMP = paths.tempRoot
  next.TEMP = paths.tempRoot
  return next
}

function disabledCliStatus(platform = process.platform) {
  return {
    platform,
    commandName: 'orca',
    commandPath: null,
    pathDirectory: null,
    pathConfigured: false,
    launcherPath: null,
    installMethod: null,
    supported: false,
    state: 'unsupported',
    currentTarget: null,
    unsupportedReason: 'platform_not_supported',
    detail: identity.DISABLED_MESSAGES.cliPath
  }
}

function disabledWslCliStatus() {
  return {
    platform: 'linux',
    commandName: 'orca-ide',
    commandPath: null,
    pathDirectory: null,
    pathConfigured: false,
    launcherPath: null,
    installMethod: null,
    supported: false,
    state: 'unsupported',
    currentTarget: null,
    unsupportedReason: 'platform_not_supported',
    detail: identity.DISABLED_MESSAGES.cliPath
  }
}

function disabledUpdateStatus() {
  return {
    state: 'error',
    message: identity.DISABLED_MESSAGES.updates,
    retryable: false
  }
}

module.exports = {
  FORBIDDEN_PROFILE_NAMES,
  isNestedPreview,
  samePath,
  isPathInside,
  resolvePreviewPaths,
  assertSafePreviewProfile,
  sanitizePreviewEnv,
  disabledCliStatus,
  disabledWslCliStatus,
  disabledUpdateStatus
}
