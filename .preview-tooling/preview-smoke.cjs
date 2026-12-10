const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { importStableBots } = require('./preview-import.cjs')

const { chromium } = createRequire(join(process.cwd(), 'package.json'))('playwright')

async function waitFor(predicate, description, timeout = 120000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) {
      return
    }
    await delay(300)
  }
  throw new Error(`Timed out waiting for ${description}`)
}

async function localPort() {
  const socket = createServer()
  await new Promise((done, reject) => {
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', done)
  })
  const { port } = socket.address()
  await new Promise((done) => socket.close(done))
  return port
}

function fixture() {
  const appData = mkdtempSync(join(tmpdir(), 'orca-preview-smoke-'))
  const source = join(appData, 'orca')
  const target = join(appData, 'Orca Bot Groups Preview')
  const imported = join(appData, 'Orca Bot Groups Preview - Imported')
  mkdirSync(source)
  mkdirSync(join(appData, 'home'))
  const sourceData = JSON.stringify({
    schemaVersion: 1,
    ui: {
      botSidebarFolders: {
        folders: [
          { id: 'fixture-folder', name: 'Imported Folder', parentId: null },
          { id: 'nested-fixture-folder', name: 'Nested Folder', parentId: 'fixture-folder' }
        ],
        placements: {},
        groupParents: {}
      }
    }
  })
  writeFileSync(join(source, 'orca-data.json'), sourceData)
  writeFileSync(join(source, 'account-session.json.enc'), 'Synthetic credential')
  return { appData, source, target, imported, sourceData }
}

async function launch(executable, profile, args = [], { env = {}, verify } = {}) {
  const port = await localPort()
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(ORCA_|ELECTRON_)/i.test(name))
  )
  const child = spawn(executable, [`--remote-debugging-port=${port}`, ...args], {
    cwd: profile.appData,
    env: {
      ...inherited,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_PREVIEW_TEST_APP_DATA: profile.appData,
      ELECTRON_ENABLE_LOGGING: '1',
      ...env
    },
    windowsHide: true
  })
  let logs = ''
  let spawnError
  child.on('error', (error) => { spawnError = error })
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => { logs = (logs + chunk).slice(-10000) })
  }
  let browser
  try {
    const endpoint = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 90000
    while (Date.now() < deadline && child.exitCode === null && !spawnError) {
      const response = await fetch(`${endpoint}/json/list`, {
        signal: AbortSignal.timeout(1500)
      }).then((result) => result.json()).catch(() => [])
      if (response.some((target) => target.type === 'page' && /index\.html/.test(target.url))) {
        break
      }
      await delay(500)
    }
    if (spawnError || child.exitCode !== null || Date.now() >= deadline) {
      throw spawnError ?? new Error(`Renderer did not start (exit code ${child.exitCode})`)
    }
    browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 })
    const context = browser.contexts()[0]
    const page = context.pages().find((candidate) => /index\.html/.test(candidate.url()))
    assert.ok(page, 'packaged Orca renderer')
    await page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 30000 })
    await page.waitForFunction(() => Boolean(window.api?.runtime), null, { timeout: 10000 })
    await waitFor(() => page.evaluate(async () => {
      const ui = await window.api.ui.get()
      return ui.botSidebarFolders?.folders.some((folder) => folder.id === 'nested-fixture-folder')
    }), 'the imported folder in the renderer', 10000)
    console.log(`Renderer booted (${args[0] ?? 'normal preview'})`)
    await verify?.(page, child)
  } catch (error) {
    throw new Error(`${error.message}\n${logs}`, { cause: error })
  } finally {
    await browser?.close().catch(() => {})
    if (child.exitCode === null) {
      child.kill()
      await Promise.race([
        new Promise((done) => child.once('exit', done)),
        delay(5000)
      ])
    }
    child.stdout.destroy()
    child.stderr.destroy()
  }
}

async function main() {
  const executable = resolve(process.argv[2])
  const paths = fixture()
  await launch(executable, paths)
  assert.ok(existsSync(join(paths.target, 'orca-profile-index.json')))
  assert.ok(!existsSync(join(paths.target, 'account-session.json.enc')))
  assert.equal(readFileSync(join(paths.source, 'orca-data.json'), 'utf8'), paths.sourceData)
  writeFileSync(join(paths.target, 'preview-test-marker.txt'), 'Keep this preview')
  await launch(executable, paths, ['--open-preview-import'])
  assert.ok(existsSync(join(paths.imported, 'orca-profile-index.json')))
  assert.equal(readFileSync(join(paths.target, 'preview-test-marker.txt'), 'utf8'), 'Keep this preview')
  assert.equal(readFileSync(join(paths.source, 'account-session.json.enc'), 'utf8'), 'Synthetic credential')
  if (process.platform === 'win32') {
    const previous = fixture()
    const roaming = join(previous.target, 'home', 'AppData', 'Roaming')
    mkdirSync(roaming, { recursive: true })
    const result = importStableBots({
      appData: previous.appData,
      home: join(previous.appData, 'home'),
      target: join(roaming, 'Orca Bot Groups Preview')
    })
    assert.equal(result.status, 'imported')
    await launch(executable, previous)
    assert.ok(!existsSync(join(previous.target, 'orca-profile-index.json')))
  }
  console.log('Verified first launch, separate import snapshot, existing preview data, and stable data isolation.')
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}

module.exports = { fixture, launch, waitFor }
