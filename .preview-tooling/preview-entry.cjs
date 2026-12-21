'use strict'

const { appendFileSync, existsSync, mkdirSync } = require('node:fs')
const { basename, dirname, isAbsolute, join } = require('node:path')
const { app, ipcMain, session } = require('electron')
const identity = require('./preview-identity.cjs')
const guard = require('./preview-runtime-guard.cjs')
const { getSeedState, consumeSeed } = require('./preview-folder-seed.cjs')
const { importStableBots } = require('./preview-import.cjs')

const diagnosticRoot =
  process.env.ORCA_PREVIEW_DIAGNOSTICS === '1' &&
  typeof process.env.ORCA_PREVIEW_TEST_APP_DATA === 'string' &&
  isAbsolute(process.env.ORCA_PREVIEW_TEST_APP_DATA)
    ? process.env.ORCA_PREVIEW_TEST_APP_DATA
    : null
const diagnosticFile = diagnosticRoot
  ? join(diagnosticRoot, 'preview-startup-diagnostic.log')
  : null

function describeError(error) {
  return error instanceof Error ? error.stack || error.message : String(error)
}

function writeDiagnostic(stage, details = {}) {
  if (!diagnosticFile) {
    return
  }
  try {
    appendFileSync(
      diagnosticFile,
      `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, stage, ...details })}\n`,
      'utf8'
    )
  } catch {
    // Diagnostics must never alter preview startup.
  }
}

function resolveInitialPath(name) {
  try {
    const value = app.getPath(name)
    if (typeof value === 'string' && value.trim().length > 0) {
      return value
    }
  } catch {
    // Electron may not expose native Windows known-folder paths before ready.
  }
  if (name === 'appData') {
    if (process.platform === 'win32') {
      if (process.env.APPDATA) {
        return process.env.APPDATA
      }
      if (process.env.USERPROFILE) {
        return join(process.env.USERPROFILE, 'AppData', 'Roaming')
      }
    } else if (process.platform === 'darwin') {
      if (process.env.HOME) {
        return join(process.env.HOME, 'Library', 'Application Support')
      }
    } else {
      if (process.env.XDG_CONFIG_HOME) {
        return process.env.XDG_CONFIG_HOME
      }
      if (process.env.HOME) {
        return join(process.env.HOME, '.config')
      }
    }
  }
  if (name === 'home') {
    const home = process.env.USERPROFILE || process.env.HOME
    if (home) {
      return home
    }
  }
  throw new Error(`Preview could not resolve its ${name} path before startup`)
}

function readConfiguredPath(name) {
  try {
    return app.getPath(name)
  } catch (error) {
    return `unavailable: ${error instanceof Error ? error.message : String(error)}`
  }
}

process.once('exit', (code) => writeDiagnostic('process-exit', { code }))
process.on('uncaughtExceptionMonitor', (error, origin) => {
  writeDiagnostic('uncaught-exception', { origin, error: describeError(error) })
})
writeDiagnostic('entry-start', {
  argv: process.argv,
  execPath: process.execPath,
  electron: process.versions.electron,
  node: process.versions.node
})

const originalAppData = resolveInitialPath('appData')
const originalHome = resolveInitialPath('home')
const paths = guard.resolvePreviewPaths({ appData: originalAppData, home: originalHome })
guard.assertSafePreviewProfile(paths)
writeDiagnostic('paths-resolved', {
  originalAppData,
  originalHome,
  testMode: paths.testMode,
  profileRoot: paths.profileRoot,
  sourceRoot: paths.sourceRoot,
  sourceHome: paths.sourceHome
})

app.setName(identity.PRODUCT_NAME)

const profileExistsBeforeImport = existsSync(paths.profileRoot)
writeDiagnostic('import-check', { profileExists: profileExistsBeforeImport })
if (!profileExistsBeforeImport) {
  writeDiagnostic('import-start')
  try {
    const result = importStableBots({
      sourceRoot: paths.sourceRoot,
      targetRoot: paths.profileRoot,
      sourceHome: paths.sourceHome,
      home: paths.internalHome
    })
    writeDiagnostic('import-done', { result })
    console.info('[nested-folders-preview] first-run import:', JSON.stringify(result))
  } catch (error) {
    writeDiagnostic('import-error', { error: describeError(error) })
    console.warn(
      '[nested-folders-preview] first-run import skipped:',
      error instanceof Error ? error.message : String(error)
    )
  }
}

writeDiagnostic('directories-start')
for (const directory of [
  paths.profileRoot,
  paths.userData,
  paths.sessionData,
  paths.internalHome,
  paths.envAppData,
  paths.localAppData,
  paths.tempRoot,
  join(paths.profileRoot, 'xdg', 'config'),
  join(paths.profileRoot, 'xdg', 'data'),
  join(paths.profileRoot, 'xdg', 'cache'),
  join(paths.profileRoot, 'tools', 'codex'),
  join(paths.profileRoot, 'tools', 'claude'),
  join(paths.profileRoot, 'tools', 'gh')
]) {
  mkdirSync(directory, { recursive: true })
}
writeDiagnostic('directories-done')

app.setPath('appData', paths.envAppData)
app.setPath('userData', paths.userData)
app.setPath('sessionData', paths.sessionData)
app.setPath('home', paths.internalHome)
app.setPath('temp', paths.tempRoot)
if (paths.platform === 'win32') {
  app.commandLine.appendSwitch('user-data-dir', paths.profileRoot)
}
app.setAsDefaultProtocolClient = () => false
app.setAppUserModelId(identity.APP_ID)
writeDiagnostic('paths-configured', {
  appData: readConfiguredPath('appData'),
  userData: readConfiguredPath('userData'),
  sessionData: readConfiguredPath('sessionData'),
  home: readConfiguredPath('home'),
  temp: readConfiguredPath('temp'),
  userDataDirSwitch: app.commandLine.hasSwitch('user-data-dir')
})

const sanitizedEnv = guard.sanitizePreviewEnv(process.env, paths)
for (const key of Object.keys(process.env)) {
  if (!(key in sanitizedEnv)) {
    delete process.env[key]
  }
}
for (const [key, value] of Object.entries(sanitizedEnv)) {
  if (value !== undefined) {
    process.env[key] = value
  }
}
if (diagnosticRoot) {
  process.env.ORCA_STARTUP_DIAGNOSTICS = '1'
}
writeDiagnostic('env-configured', {
  preview: process.env[identity.PREVIEW_ENV],
  background: process.env.ORCA_BACKGROUND_LAUNCH,
  startupDiagnostics: process.env.ORCA_STARTUP_DIAGNOSTICS || null
})

function isAllowedSeedFrame(event) {
  try {
    const frame = event.senderFrame
    if (!frame || !event.sender || frame !== event.sender.mainFrame) {
      return false
    }
    const url = new URL(frame.url)
    if (url.protocol !== 'file:') {
      return false
    }
    const pathname = decodeURIComponent(url.pathname).replace(/\\/g, '/')
    return /(^|\/)out\/renderer\//.test(pathname)
  } catch {
    return false
  }
}

ipcMain.on('orca-preview-folder-seed:get', (event) => {
  event.returnValue = isAllowedSeedFrame(event)
    ? getSeedState(paths.profileRoot)
    : { status: 'forbidden' }
})

ipcMain.on('orca-preview-folder-seed:consume', (event, payload) => {
  if (!isAllowedSeedFrame(event)) {
    event.returnValue = { consumed: false, reason: 'forbidden' }
    return
  }
  try {
    event.returnValue = consumeSeed(
      paths.profileRoot,
      payload && typeof payload.seedHash === 'string' ? payload.seedHash : ''
    )
  } catch (error) {
    event.returnValue = {
      consumed: false,
      reason: error instanceof Error ? error.message : String(error)
    }
  }
})
writeDiagnostic('ipc-registered')

app.whenReady().then(
  () => {
    writeDiagnostic('app-ready', {
      packaged: app.isPackaged,
      version: app.getVersion(),
      name: app.getName(),
      exe: basename(process.execPath)
    })
    try {
      const preloadFile = join(
        process.resourcesPath,
        'preview',
        'preview-folder-seed-preload.cjs'
      )
      const ses = session.defaultSession
      if (typeof ses.registerPreloadScript === 'function') {
        ses.registerPreloadScript({
          id: 'orca-nested-folders-preview-folder-seed',
          type: 'frame',
          filePath: preloadFile
        })
      } else if (typeof ses.setPreloads === 'function') {
        const existing = typeof ses.getPreloads === 'function' ? ses.getPreloads() : []
        if (!existing.includes(preloadFile)) {
          ses.setPreloads([...existing, preloadFile])
        }
      }
      writeDiagnostic('preload-registered', { preloadFile })
    } catch (error) {
      writeDiagnostic('preload-error', { error: describeError(error) })
      console.warn(
        '[nested-folders-preview] preload registration failed:',
        error instanceof Error ? error.message : String(error)
      )
    }
    if (
      app.isPackaged &&
      (app.getVersion() !== identity.VERSION ||
        basename(process.execPath).toLowerCase() !== identity.EXECUTABLE_FILE.toLowerCase())
    ) {
      console.error(
        `[nested-folders-preview] identity mismatch: version=${app.getVersion()} exe=${basename(process.execPath)}`
      )
      writeDiagnostic('identity-mismatch', {
        actualVersion: app.getVersion(),
        expectedVersion: identity.VERSION,
        actualExe: basename(process.execPath),
        expectedExe: identity.EXECUTABLE_FILE
      })
      app.exit(1)
    }
  },
  (error) => {
    writeDiagnostic('readiness-error', { error: describeError(error) })
    console.error('[nested-folders-preview] readiness failed:', error)
    app.exit(1)
  }
)

writeDiagnostic('main-require-start')
try {
  require('./index.js')
  writeDiagnostic('main-require-done')
} catch (error) {
  writeDiagnostic('main-require-error', { error: describeError(error) })
  throw error
}
