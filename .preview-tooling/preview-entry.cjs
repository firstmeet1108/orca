const { app, dialog, Menu, MenuItem } = require('electron')
const { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs')
const { isAbsolute, join } = require('node:path')
const { importStableBots } = require('./preview-import.cjs')
const { configureNativeUpdater, registerMacArchiveUpdates } = require('./preview-updater.cjs')
const { orcaPreview } = require('../../package.json')

const previewName = 'Orca Bot Groups Preview'
const snapshotFlag = '--open-preview-import'
const launchEnvironment = { ...process.env }
const background = process.env.ORCA_BACKGROUND_LAUNCH === '1'
const testPath = process.env.ORCA_PREVIEW_TEST_APP_DATA
const testAppData = background && testPath && isAbsolute(testPath) ? testPath : null
const appData = testAppData ?? app.getPath('appData')
const sourceHome = testAppData ? join(appData, 'home') : app.getPath('home')
const defaultProfile = join(appData, previewName)
const snapshotProfile = join(appData, `${previewName} - Imported`)
const resumeFile = join(snapshotProfile, 'preview-update-restart.json')
const currentVersion = app.getVersion()
const isSnapshot = resumeImportedProfile() || process.argv.includes(snapshotFlag)
const previewProfile = isSnapshot ? snapshotProfile : defaultProfile
const previewHome = join(previewProfile, 'home')
const previewSession = join(previewProfile, 'session')
const previewAppData = join(previewHome, 'AppData', 'Roaming')
const previewLocalAppData = join(previewHome, 'AppData', 'Local')
const legacyWindowsProfile = join(previewAppData, previewName)
const userDataProfile =
  process.platform === 'win32' &&
  lstatSync(legacyWindowsProfile, { throwIfNoEntry: false })?.isDirectory() &&
  lstatSync(join(legacyWindowsProfile, 'orca-profile-index.json'), { throwIfNoEntry: false })?.isFile()
    ? legacyWindowsProfile
    : previewProfile

if (testAppData) {
  process.on('uncaughtException', (error) => {
    console.error('[preview] Startup failed:', error)
    app.exit(1)
  })
}

function importProfile(target) {
  return importStableBots({ appData, home: sourceHome, target })
}

function preparePreviewDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (!lstatSync(path).isDirectory()) {
    throw new Error('Preview data directory must be a local directory')
  }
}

function resumeImportedProfile() {
  try {
    const { version, expires } = JSON.parse(readFileSync(resumeFile, 'utf8'))
    if (version === currentVersion && expires > Date.now()) {
      unlinkSync(resumeFile)
      return true
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('[preview] Could not restore the imported profile after update:', error)
    }
  }
  return false
}

try {
  const result = importProfile(previewProfile)
  console.info('[preview] Stable data:', result)
} catch (error) {
  console.error('[preview] Could not import stable data:', error)
}

preparePreviewDir(previewProfile)
preparePreviewDir(previewHome)
preparePreviewDir(previewSession)
preparePreviewDir(previewAppData)
app.setName(previewName)
app.setPath('appData', previewAppData)
app.setPath('userData', userDataProfile)
app.setPath('sessionData', previewSession)
app.setPath('home', previewHome)

if (process.platform === 'win32') {
  app.commandLine.appendSwitch('user-data-dir', userDataProfile)
  app.setAsDefaultProtocolClient = () => false
  const setAppUserModelId = app.setAppUserModelId.bind(app)
  app.setAppUserModelId = () => setAppUserModelId('world.firstmeet.orca-bot-groups-preview')
}

const mode = orcaPreview.updateMode
const updateSettings = {
  background,
  fixtureOrigin: testAppData && orcaPreview.testFeed === true ? process.env.ORCA_PREVIEW_TEST_FEED : null,
  testInstallerState:
    testAppData && orcaPreview.testFeed === true
      ? process.env.ORCA_PREVIEW_TEST_INSTALLER_STATE
      : null,
  currentVersion,
  teamId: orcaPreview.teamId,
  launchEnvironment,
  onInstall(version) {
    if (isSnapshot) {
      const temporary = `${resumeFile}.${process.pid}.tmp`
      writeFileSync(temporary, JSON.stringify({ version, expires: Date.now() + 30 * 60 * 1000 }), {
        mode: 0o600
      })
      renameSync(temporary, resumeFile)
    }
  }
}

if (mode === 'native') {
  let configuredUpdater
  globalThis[Symbol.for('orca.preview.configure-updater')] = (updater) =>
    configuredUpdater ??= configureNativeUpdater(updater, updateSettings)
} else {
  registerMacArchiveUpdates(updateSettings)
}

Object.assign(process.env, {
  ORCA_BOT_GROUPS_PREVIEW: '1',
  ORCA_PREVIEW_UPDATE_MODE: mode,
  ORCA_USER_DATA_PATH: userDataProfile,
  ORCA_TELEMETRY_DISABLED: '1',
  HOME: previewHome,
  XDG_CONFIG_HOME: join(previewHome, '.config'),
  XDG_DATA_HOME: join(previewHome, '.local', 'share'),
  XDG_STATE_HOME: join(previewHome, '.local', 'state'),
  XDG_CACHE_HOME: join(previewHome, '.cache'),
  CODEX_HOME: join(previewHome, '.codex'),
  CLAUDE_CONFIG_DIR: join(previewHome, '.claude'),
  GH_CONFIG_DIR: join(previewHome, '.config', 'gh')
})
if (process.platform === 'win32') {
  preparePreviewDir(previewLocalAppData)
  process.env.APPDATA = previewAppData
  process.env.LOCALAPPDATA = previewLocalAppData
  process.env.USERPROFILE = previewHome
} else {
  process.env.ZDOTDIR = previewHome
}

let switching = false
function switchProfile() {
  if (switching || background) {
    return
  }
  switching = true
  try {
    if (!isSnapshot && importProfile(snapshotProfile).status === 'no-source') {
      dialog.showMessageBoxSync({
        type: 'info',
        message: 'No stable Orca profile was found on this computer.'
      })
      return
    }
    app.relaunch({ args: isSnapshot ? [] : [snapshotFlag] })
    app.quit()
  } catch (error) {
    console.error('[preview] Could not open the imported profile:', error)
    dialog.showMessageBoxSync({
      type: 'error',
      message: 'Could not import stable Orca data. Your current preview is still open.'
    })
  } finally {
    switching = false
  }
}

const setApplicationMenu = Menu.setApplicationMenu.bind(Menu)
Menu.setApplicationMenu = (menu) => {
  const section = menu?.items[0]?.submenu
  if (section && !menu.getMenuItemById('orca-preview-import-stable')) {
    section.append(new MenuItem({ type: 'separator' }))
    section.append(new MenuItem({
      id: 'orca-preview-import-stable',
      label: isSnapshot ? 'Open Regular Preview' : 'Import Stable Orca Data',
      click: switchProfile
    }))
  }
  setApplicationMenu(menu)
}

try {
  require('./index.js')
} catch (error) {
  console.error('[preview] Could not load Orca:', error)
  if (background) {
    app.exit(1)
  } else {
    throw error
  }
}
