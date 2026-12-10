const { copyFileSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

function replaceOnce(path, anchor, replacement) {
  const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
  if (text.split(anchor).length !== 2) {
    throw new Error(`Expected one preview build hook in ${path}`)
  }
  writeFileSync(path, text.replace(anchor, () => replacement))
}

const updaterLoader = 'src/main/updater/electron-updater-loader.ts'
replaceOnce(updaterLoader, "  return (require('electron-updater') as { autoUpdater: ElectronAutoUpdater }).autoUpdater",
  `  const { autoUpdater } = require('electron-updater') as { autoUpdater: ElectronAutoUpdater }
  const previewHooks = globalThis as typeof globalThis & {
    [key: symbol]: ((updater: ElectronAutoUpdater) => ElectronAutoUpdater) | undefined
  }
  return previewHooks[Symbol.for('orca.preview.configure-updater')]?.(autoUpdater) ?? autoUpdater`)

const releaseFeed = 'src/main/updater/releases/updater-release-feed.ts'
const pinFeed = "  ): Promise<'ready' | 'not-available'> {\n    const attemptId = this.activeUpdateCheckAttemptId"
replaceOnce(releaseFeed, pinFeed, `  ): Promise<'ready' | 'not-available'> {
    if (process.env.ORCA_PREVIEW_UPDATE_MODE === 'native') {
      return 'ready'
    }
    const attemptId = this.activeUpdateCheckAttemptId`)

const events = 'src/main/updater/updater-events.ts'
replaceOnce(events, 'isLocalBuildCheck() || isPinnedBuildCheck()\n            ? null',
  "isLocalBuildCheck() || isPinnedBuildCheck() || process.env.ORCA_PREVIEW_UPDATE_MODE\n            ? null")
replaceOnce(events, '        setAvailableReleaseUrl(null)', `        const previewReleaseUrl = (info as { previewReleaseUrl?: string }).previewReleaseUrl
        setAvailableReleaseUrl(process.env.ORCA_PREVIEW_UPDATE_MODE ? previewReleaseUrl ?? null : null)`)

const service = 'src/main/updater/updater-service.ts'
replaceOnce(service, "import type { BrowserWindow } from 'electron'",
  "import { app, type BrowserWindow } from 'electron'")
replaceOnce(service, '  updater.checkForUpdates()\n', `  if (process.env.ORCA_PREVIEW_UPDATE_MODE !== 'archive') {
    updater.checkForUpdates()
  }
`)
replaceOnce(service, '  updater.checkForUpdatesFromMenu(options)\n', `  if (process.env.ORCA_PREVIEW_UPDATE_MODE === 'archive') {
    app.emit('orca-preview-check-for-updates')
    return
  }
  updater.checkForUpdatesFromMenu(process.env.ORCA_PREVIEW_UPDATE_MODE ? undefined : options)
`)
replaceOnce(service, '  return updater.listAvailableReleaseBuilds(channel, options)\n',
  '  return process.env.ORCA_PREVIEW_UPDATE_MODE ? [] : updater.listAvailableReleaseBuilds(channel, options)\n')
replaceOnce(service, '  updater.setupAutoUpdater(mainWindow, opts)\n', `  if (process.env.ORCA_PREVIEW_UPDATE_MODE !== 'archive') {
    updater.setupAutoUpdater(mainWindow, opts)
  }
`)

if (process.platform === 'win32') {
  replaceOnce('native/windows-cli-launcher/src/main.rs',
    'app_directory.join("Orca.exe")', 'app_directory.join("OrcaBotGroupsPreview.exe")')
}

copyFileSync(join(__dirname, 'electron-builder.preview.cjs'), 'config/electron-builder.preview.cjs')

const compileCache = 'config/scripts/generate-node-compile-cache.cjs'
const cacheScript = readFileSync(compileCache, 'utf8')
writeFileSync(compileCache,
  `${cacheScript}\nmodule.exports.generateNodeCompileCache = async () => ({ skipped: true })\n`)
