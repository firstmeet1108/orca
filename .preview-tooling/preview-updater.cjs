const { app, BrowserWindow, dialog, net, shell } = require('electron')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { createWriteStream, writeFileSync } = require('node:fs')
const { mkdir, mkdtemp, rm, rmdir } = require('node:fs/promises')
const { join } = require('node:path')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { findPreviewUpdate } = require('./preview-update.cjs')

const checkEvent = 'orca-preview-check-for-updates'

function previewUpdatePlatform() {
  return process.platform === 'win32' ? `windows-${process.arch}` : `macos-${process.arch}`
}

function previewUpdateLookup({ currentVersion, teamId, fixtureOrigin }) {
  const fixture = /^http:\/\/127\.0\.0\.1:\d+$/.test(fixtureOrigin ?? '') ? fixtureOrigin : null
  return () => findPreviewUpdate({
    currentVersion,
    platform: previewUpdatePlatform(),
    fetch: (url, options) => net.fetch(url, { ...options, credentials: 'omit' }),
    ...(fixture && { listing: `${fixture}/releases`, downloads: `${fixture}/download` }),
    teamId
  })
}

function configureNativeUpdater(updater, settings) {
  const lookup = previewUpdateLookup(settings)
  class PreviewUpdateProvider {
    isUseMultipleRangeRequest = false

    setRequestHeaders() {}

    async getLatestVersion() {
      const release = await lookup()
      if (!release) {
        return { version: settings.currentVersion, files: [] }
      }
      if (!['nsis', 'mac-signed'].includes(release.kind)) {
        throw new Error('This preview update requires a manual installation')
      }
      return {
        version: release.version,
        releaseDate: release.releaseDate,
        previewReleaseUrl: release.releaseUrl,
        vendor: { daemonProtocolVersion: release.daemonProtocolVersion },
        files: [{ url: release.url, size: release.size, sha512: release.sha512 }]
      }
    }

    resolveFiles(info) {
      return info.files.map((file) => ({ url: new URL(file.url), info: file }))
    }
  }

  updater.setFeedURL({ provider: 'custom', updateProvider: PreviewUpdateProvider })
  updater.setFeedURL = () => {}
  updater.allowPrerelease = true
  updater.disableWebInstaller = true
  if (process.platform === 'win32') {
    if (settings.testInstallerState) {
      updater.spawnLog = (program, args, env, stdio) => new Promise((resolve, reject) => {
        const child = spawn(program, args.filter((arg) => arg !== '--force-run'), {
          env: { ...settings.launchEnvironment, ...env },
          stdio: stdio ?? 'ignore',
          detached: true,
          windowsHide: true
        })
        child.once('error', reject)
        child.unref()
        try {
          writeFileSync(
            settings.testInstallerState,
            JSON.stringify({ pid: child.pid, program }),
            { mode: 0o600 }
          )
          resolve(true)
        } catch (error) {
          reject(error)
        }
      })
    } else {
      const spawnInstaller = updater.spawnLog.bind(updater)
      updater.spawnLog = (program, args, env, stdio) =>
        spawnInstaller(program, args, { ...settings.launchEnvironment, ...env }, stdio)
    }
  }
  const download = updater.downloadUpdate.bind(updater)
  updater.downloadUpdate = (...args) => {
    updater.disableDifferentialDownload = true
    return download(...args)
  }
  let downloadedVersion
  updater.on('update-downloaded', ({ version }) => { downloadedVersion = version })
  const install = updater.quitAndInstall.bind(updater)
  updater.quitAndInstall = (...args) => {
    if (downloadedVersion) {
      settings.onInstall(downloadedVersion)
    }
    return install(...args)
  }
  return updater
}

async function downloadMacArchive(release, window) {
  const downloads = app.getPath('downloads')
  await mkdir(downloads, { recursive: true })
  const folder = await mkdtemp(join(downloads, 'Orca Bot Groups Preview-'))
  const destination = join(folder, release.name)
  const signal = AbortSignal.timeout(30 * 60 * 1000)
  try {
    const response = await net.fetch(release.url, { credentials: 'omit', signal })
    if (!response.ok || !response.body || !response.url.startsWith('https://')) {
      throw new Error(`Could not download the preview (HTTP ${response.status})`)
    }
    const hash = createHash('sha512')
    let bytes = 0
    const verify = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length
        if (bytes > release.size) {
          callback(new Error('Preview download exceeds its advertised size'))
          return
        }
        hash.update(chunk)
        if (window && !window.isDestroyed()) {
          window.setProgressBar(bytes / release.size)
        }
        callback(null, chunk)
      }
    })
    await pipeline(response.body, verify, createWriteStream(destination, { flags: 'wx' }), { signal })
    if (bytes !== release.size || hash.digest('base64') !== release.sha512) {
      throw new Error('Preview download checksum mismatch')
    }
    return destination
  } catch (error) {
    await rm(destination, { force: true }).catch(() => {})
    await rmdir(folder).catch(() => {})
    throw error
  } finally {
    if (window && !window.isDestroyed()) {
      window.setProgressBar(-1)
    }
  }
}

function registerMacArchiveUpdates(settings) {
  const lookup = previewUpdateLookup(settings)
  let checking = false
  app.on(checkEvent, async () => {
    if (settings.background || checking) {
      return
    }
    checking = true
    const window = BrowserWindow.getFocusedWindow()
    try {
      const release = await lookup()
      if (!release) {
        await dialog.showMessageBox({ message: 'Your Bot Groups preview is up to date.' })
        return
      }
      const { response } = await dialog.showMessageBox({
        type: 'info',
        message: `Bot Groups Preview ${release.version} is available`,
        detail: 'Download and verify the app here. Quit the preview and replace it with the downloaded copy to install.',
        buttons: ['Download', 'Later'],
        defaultId: 0,
        cancelId: 1
      })
      if (response === 0) {
        const path = await downloadMacArchive(release, window)
        shell.showItemInFolder(path)
        await dialog.showMessageBox({
          message: 'Preview update downloaded and verified.',
          detail: 'Quit the preview, extract the ZIP, and replace Orca Bot Groups Preview.app.'
        })
      }
    } catch (error) {
      await dialog.showMessageBox({
        type: 'error',
        message: 'Could not update the Bot Groups preview.',
        detail: error.message
      })
    } finally {
      checking = false
    }
  })
}

module.exports = { checkEvent, configureNativeUpdater, registerMacArchiveUpdates }
