'use strict'

const { existsSync, mkdirSync } = require('node:fs')
const { basename, join } = require('node:path')
const { app, ipcMain, session } = require('electron')
const identity = require('./preview-identity.cjs')
const guard = require('./preview-runtime-guard.cjs')
const { getSeedState, consumeSeed } = require('./preview-folder-seed.cjs')
const { importStableBots } = require('./preview-import.cjs')

const originalAppData = app.getPath('appData')
const originalHome = app.getPath('home')
const paths = guard.resolvePreviewPaths({ appData: originalAppData, home: originalHome })
guard.assertSafePreviewProfile(paths)

app.setName(identity.PRODUCT_NAME)

try {
  if (!existsSync(paths.profileRoot)) {
    const result = importStableBots({
      sourceRoot: paths.sourceRoot,
      targetRoot: paths.profileRoot,
      sourceHome: paths.sourceHome,
      home: paths.internalHome
    })
    console.info('[nested-folders-preview] first-run import:', JSON.stringify(result))
  }
} catch (error) {
  console.warn(
    '[nested-folders-preview] first-run import skipped:',
    error instanceof Error ? error.message : String(error)
  )
}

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

app.setPath('appData', paths.profileRoot)
app.setPath('userData', paths.userData)
app.setPath('sessionData', paths.sessionData)
app.setPath('home', paths.internalHome)
app.setPath('temp', paths.tempRoot)
if (paths.platform === 'win32') {
  app.commandLine.appendSwitch('user-data-dir', paths.profileRoot)
}
app.setAsDefaultProtocolClient = () => false
app.setAppUserModelId(identity.APP_ID)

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

app.whenReady().then(
  () => {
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
    } catch (error) {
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
      app.exit(1)
    }
  },
  (error) => {
    console.error('[nested-folders-preview] readiness failed:', error)
    app.exit(1)
  }
)

require('./index.js')
