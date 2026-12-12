const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { copyFile, mkdir, readFile, stat, writeFile } = require('node:fs/promises')
const { createServer } = require('node:http')
const { basename, dirname, join, resolve } = require('node:path')
const { pipeline } = require('node:stream/promises')
const { promisify } = require('node:util')
const { fixture, launch, waitFor } = require('./preview-smoke.cjs')
const { manifestName, tagPrefix, validateManifest } = require('./preview-update.cjs')

async function main() {
  assert.equal(process.platform, 'win32')
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Use a disposable Windows Actions runner')
  const [installer, olderAsar, currentAsar] = process.argv.slice(2).map((path) => resolve(path))
  const asset = basename(installer)
  const metadata = manifestName('windows-x64')
  const contents = await readFile(join(dirname(installer), metadata))
  const manifest = validateManifest(JSON.parse(contents), process.env.ORCA_LOCAL_BUILD_VERSION, 'windows-x64')
  assert.equal(asset, manifest.name)
  const profile = fixture()
  const installDir = join(profile.appData, 'program')
  assert.ok(!/\s/.test(installDir), 'NSIS needs an unquoted /D= argument')
  const executable = join(installDir, 'OrcaBotGroupsPreview.exe')
  const installedAsar = join(installDir, 'resources', 'app.asar')
  const processHost = join(
    installDir,
    'resources',
    'node_modules',
    '@orca',
    'process-host',
    'package.json'
  )
  const installerState = join(profile.appData, 'preview-installer.json')
  const env = {
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_PREVIEW_TEST_APP_DATA: profile.appData,
    ORCA_PREVIEW_TEST_INSTALLER_STATE: installerState
  }
  await promisify(execFile)(installer, ['/S', `/D=${installDir}`], {
    env: { ...process.env, ...env },
    timeout: 180000,
    windowsHide: true
  })
  assert.equal((await stat(installedAsar)).size, (await stat(currentAsar)).size)
  await copyFile(olderAsar, installedAsar)

  const tag = tagPrefix + manifest.version
  const downloadPath = `/download/${tag}/`
  let origin
  let installerRequests = 0
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, origin)
    const makeAsset = (name, size, digest) => ({
      name, size, digest: `sha256:${digest}`, state: 'uploaded',
      browser_download_url: `${origin}${downloadPath}${name}`
    })
    if (pathname === '/releases') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([{
        tag_name: tag, draft: false, prerelease: true, published_at: new Date().toISOString(),
        assets: [
          makeAsset(asset, manifest.size, manifest.sha256),
          makeAsset(metadata, contents.length, createHash('sha256').update(contents).digest('hex'))
        ]
      }]))
    } else if (pathname === `${downloadPath}${metadata}`) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(contents)
    } else if (pathname === `${downloadPath}${asset}`) {
      installerRequests += 1
      response.writeHead(200, {
        'content-type': 'application/octet-stream', 'content-length': manifest.size
      })
      void pipeline(createReadStream(installer), response).catch((error) => {
        response.destroy(error)
      })
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', done)
  })
  origin = `http://127.0.0.1:${server.address().port}`

  const marker = join(profile.imported, 'preview-update-restart.json')
  try {
    await mkdir(profile.target)
    const original = join(profile.target, 'verify-regular-profile.txt')
    await writeFile(original, 'Regular preview data')
    const snapshot = join(profile.imported, 'verify-imported-profile.txt')
    const olderVersion = `${manifest.version.split('-')[0]}-preview.0`
    await launch(executable, profile, ['--open-preview-import'], {
      env: { ...env, ORCA_PREVIEW_TEST_FEED: origin },
      async verify(page, child) {
        assert.equal(await page.evaluate(() => window.api.updater.getVersion()), olderVersion)
        await writeFile(snapshot, 'Imported preview data')
        const waitForState = async (state, timeout) => {
          let status
          await waitFor(async () => {
            status = await page.evaluate(() => window.api.updater.getStatus())
            return status.state === state || status.state === 'error'
          }, `updater state ${state}`, timeout)
          assert.equal(status.state, state, JSON.stringify(status))
          assert.equal(status.version, manifest.version)
        }
        await page.evaluate(() => window.api.updater.check())
        await waitForState('available', 40000)
        await page.evaluate(() => window.api.updater.download())
        await waitForState('downloaded', 120000)
        assert.ok(installerRequests > 0, 'downloaded the verified installer from the preview feed')
        const install = page.evaluate(() => window.api.updater.quitAndInstall())
        const outcome = install.catch((error) => error)
        await waitFor(async () => (await stat(marker).catch(() => null))?.isFile(), 'the imported profile restart record', 20000)
        assert.equal(JSON.parse(await readFile(marker, 'utf8')).version, manifest.version)
        await waitFor(() => child.exitCode !== null, 'the old preview to quit', 40000)
        assert.equal(child.exitCode, 0, String(await outcome))
      }
    })
    const expectedArchive = createHash('sha256').update(await readFile(currentAsar)).digest('hex')
    const processIsRunning = (pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch (error) {
        return error.code !== 'ESRCH'
      }
    }
    let state
    await waitFor(async () => {
      state = JSON.parse(
        await readFile(installerState, 'utf8').catch(() => 'null')
      )
      return Number.isInteger(state?.pid)
    }, 'the update installer process record', 30000)
    await waitFor(
      () => !processIsRunning(state.pid),
      'the update installer to finish',
      180000
    )
    await waitFor(async () => {
      const archive = await readFile(installedAsar).catch(() => null)
      return archive && createHash('sha256').update(archive).digest('hex') === expectedArchive
    }, 'NSIS to install the production build')
    await waitFor(
      async () => Boolean(await stat(processHost).catch(() => null)),
      'the installed runtime node modules',
      30000
    )
    if ((await stat(marker).catch(() => null))?.isFile()) {
      await launch(executable, profile, [], {
        env,
        async verify(page) {
          assert.equal(
            await page.evaluate(() => window.api.updater.getVersion()),
            manifest.version
          )
        }
      })
    }
    await waitFor(async () => (await stat(marker).catch(() => null)) === null, 'the updated preview to resume its imported profile')
    assert.equal(await readFile(snapshot, 'utf8'), 'Imported preview data')
    assert.equal(await readFile(original, 'utf8'), 'Regular preview data')
    assert.equal(await readFile(join(profile.source, 'orca-data.json'), 'utf8'), profile.sourceData)
    console.log(`Verified Windows install, in-app update ${olderVersion} → ${manifest.version}, relaunch and profile preservation.`)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
