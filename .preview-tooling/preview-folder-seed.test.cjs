'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const vm = require('node:vm')
const identity = require('./preview-identity.cjs')
const seedModule = require('./preview-folder-seed.cjs')

const TEST_TMP = process.env.ORCA_PREVIEW_TEST_TEMP || join(tmpdir(), 'orca-preview-tooling-tests')
const PRELOAD_PATH = join(__dirname, 'preview-folder-seed-preload.cjs')

function tempDir(t, prefix) {
  mkdirSync(TEST_TMP, { recursive: true })
  const dir = mkdtempSync(join(TEST_TMP, prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runPreload({ profileRoot, storage, pathname = '/opt/preview/out/renderer/index.html', topSelf = true }) {
  const source = readFileSync(PRELOAD_PATH, 'utf8')
  const store = new Map(Object.entries(storage || {}))
  const consumeCalls = []
  const getCalls = []
  const ipcRenderer = {
    sendSync(channel, payload) {
      if (channel === 'orca-preview-folder-seed:get') {
        getCalls.push(channel)
        return seedModule.getSeedState(profileRoot)
      }
      if (channel === 'orca-preview-folder-seed:consume') {
        consumeCalls.push(payload)
        return seedModule.consumeSeed(profileRoot, payload && payload.seedHash)
      }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    }
  }
  const localStorage = {
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    }
  }
  const windowObject = { localStorage, top: null }
  windowObject.top = topSelf ? windowObject : {}
  const context = {
    require(name) {
      if (name === 'electron') {
        return { ipcRenderer }
      }
      throw new Error(`Unexpected require: ${name}`)
    },
    window: windowObject,
    location: { protocol: 'file:', pathname },
    decodeURIComponent
  }
  vm.runInNewContext(source, context, { filename: PRELOAD_PATH })
  return { store, consumeCalls, getCalls, windowObject }
}

function seedRaw() {
  return JSON.stringify({
    folders: [
      {
        id: 'qa-parent',
        name: 'Parent Folder',
        icon: 'Layers',
        folded: false,
        keys: ['folder:qa-child', 'local/bot-one']
      },
      {
        id: 'qa-child',
        name: 'Child Folder',
        icon: 'Book',
        folded: false,
        keys: ['local/bot-two']
      }
    ],
    loose: ['local/bot-three']
  })
}

test('canonicalLayoutFromMirror keeps nested folders, filters non-local keys, breaks cycles, preserves empty folders and loose bots', () => {
  const mirror = {
    folders: [
      {
        id: 'a',
        name: ' A ',
        icon: { type: 'image', source: 'upload', data: '<script>' },
        color: 'red',
        folded: false,
        parentId: 'c',
        keys: ['folder:b', 'local/bot1', 'remote/remote-bot', 'local/unknown', 'garbage']
      },
      {
        id: 'b',
        name: 'B',
        icon: 'Book',
        folded: true,
        parentId: 'a',
        keys: ['folder:a', 'folder:c', 'local/bot2']
      },
      {
        id: 'c',
        name: 'C',
        icon: 42,
        folded: false,
        keys: ['local/bot3', 'folder:b']
      },
      {
        id: 'd',
        name: 'Empty',
        icon: 'Star',
        folded: false,
        parentId: 'b',
        keys: []
      },
      { id: 'a', name: 'Duplicate ID', folded: false, keys: ['local/bot1'] },
      { id: 'bad/id', name: 'Bad ID', folded: false, keys: [] }
    ],
    loose: ['folder:d', 'local/bot4', 'remote/nope', 'folder:missing', 'local/bot1']
  }
  const layout = seedModule.canonicalLayoutFromMirror(mirror, ['bot1', 'bot2', 'bot3', 'bot4'])
  assert.deepEqual(layout.folders, [
    { id: 'a', name: 'A', icon: 'Layers', color: 'red', folded: false, keys: ['folder:b', 'local/bot1'] },
    { id: 'b', name: 'B', icon: 'Book', folded: true, keys: ['local/bot2', 'folder:d'] },
    { id: 'c', name: 'C', icon: 'Layers', folded: false, keys: ['local/bot3', 'folder:a'] },
    { id: 'd', name: 'Empty', icon: 'Star', folded: false, keys: [] }
  ])
  assert.deepEqual(layout.loose, ['local/bot4'])
  assert.doesNotThrow(() => seedModule.validateCanonicalLayout(JSON.stringify(layout)))

  const empty = seedModule.canonicalLayoutFromMirror({}, ['zeta'])
  assert.deepEqual(empty, { folders: [], loose: ['local/zeta'] })
  assert.deepEqual(seedModule.canonicalLayoutFromMirror(null, []), { folders: [], loose: [] })
})

test('validateCanonicalLayout rejects malformed layouts and unknown keys', () => {
  assert.throws(() => seedModule.validateCanonicalLayout('not json'), /not valid JSON/)
  assert.throws(() => seedModule.validateCanonicalLayout('[]'), /must be an object/)
  assert.throws(
    () =>
      seedModule.validateCanonicalLayout(
        JSON.stringify({ folders: [{ id: 'a', name: 'A', icon: 'Layers', folded: false, keys: ['folder:missing'] }], loose: [] })
      ),
    /unknown folder/
  )
  assert.throws(
    () =>
      seedModule.validateCanonicalLayout(
        JSON.stringify({ folders: [], loose: ['remote/bot'] })
      ),
    /not an imported local bot/
  )
  assert.throws(
    () =>
      seedModule.validateCanonicalLayout(
        JSON.stringify({
          folders: [
            { id: 'same', name: 'One', icon: 'Layers', folded: false, keys: [] },
            { id: 'same', name: 'Two', icon: 'Layers', folded: false, keys: [] }
          ],
          loose: []
        })
      ),
    /invalid or duplicated/
  )
})

test('seed hash and consume marker are one-shot and tampering is rejected without consuming', (t) => {
  const profileRoot = tempDir(t, 'seed-state-')
  const raw = seedRaw()
  const written = seedModule.writeSeedFile(profileRoot, raw)
  assert.equal(written.seedHash, seedModule.sha256(raw))
  assert.deepEqual(readdirSync(profileRoot).filter((name) => name.includes('.tmp-')), [])

  const read = seedModule.readSeed(profileRoot)
  assert.equal(read.status, 'available')
  assert.equal(read.raw, raw)
  assert.equal(read.seedHash, written.seedHash)
  assert.equal(seedModule.getSeedState(profileRoot).status, 'available')
  assert.equal(seedModule.hasConsumedMarker(profileRoot), false)
  assert.equal(seedModule.consumeSeed(profileRoot, '0'.repeat(64)).consumed, false)
  assert.equal(seedModule.hasConsumedMarker(profileRoot), false)
  assert.equal(seedModule.consumeSeed(profileRoot, written.seedHash).consumed, true)
  assert.equal(seedModule.hasConsumedMarker(profileRoot), true)
  assert.equal(seedModule.getSeedState(profileRoot).status, 'consumed')
  assert.deepEqual(seedModule.consumeSeed(profileRoot, written.seedHash), {
    consumed: true,
    alreadyConsumed: true
  })

  seedModule.writeSeedFile(profileRoot, JSON.stringify({ folders: [], loose: [] }))
  assert.equal(seedModule.getSeedState(profileRoot).status, 'consumed')
  assert.throws(
    () => seedModule.writeSeedFile(profileRoot, '{"folders":[]}'),
    /requires folders and loose arrays/
  )
  assert.deepEqual(readdirSync(profileRoot).filter((name) => name.includes('.tmp-')), [])

  const tamperedRoot = tempDir(t, 'seed-tampered-')
  const tamperedRaw = seedRaw()
  const tamperedWrite = seedModule.writeSeedFile(tamperedRoot, tamperedRaw)
  const seedPath = join(tamperedRoot, identity.SEED_FILE)
  const parsed = JSON.parse(readFileSync(seedPath, 'utf8'))
  parsed.raw = JSON.stringify({ folders: [], loose: ['local/injected'] })
  writeFileSync(seedPath, JSON.stringify(parsed))
  assert.equal(seedModule.readSeed(tamperedRoot).status, 'invalid')
  assert.equal(seedModule.getSeedState(tamperedRoot).status, 'invalid')
  assert.equal(seedModule.consumeSeed(tamperedRoot, tamperedWrite.seedHash).consumed, false)
  assert.equal(seedModule.hasConsumedMarker(tamperedRoot), false)
})

test('preload seeds canonical renderer localStorage once, never overwrites existing layout, and never resurrects after clearing', (t) => {
  const profileRoot = tempDir(t, 'preload-first-')
  const raw = seedRaw()
  seedModule.writeSeedFile(profileRoot, raw)

  const first = runPreload({ profileRoot, storage: {} })
  assert.equal(first.windowObject.api, undefined, 'preload does not depend on window.api')
  assert.equal(first.store.get(identity.CANONICAL_FOLDER_KEY), raw)
  assert.equal(first.consumeCalls.length, 1)
  assert.equal(first.consumeCalls[0].seedHash, seedModule.sha256(raw))
  assert.equal(seedModule.getSeedState(profileRoot).status, 'consumed')

  first.store.delete(identity.CANONICAL_FOLDER_KEY)
  const afterClear = runPreload({ profileRoot, storage: Object.fromEntries(first.store) })
  assert.equal(afterClear.store.has(identity.CANONICAL_FOLDER_KEY), false)
  assert.equal(afterClear.consumeCalls.length, 0)
  assert.equal(seedModule.getSeedState(profileRoot).status, 'consumed')

  const existingRoot = tempDir(t, 'preload-existing-')
  seedModule.writeSeedFile(existingRoot, raw)
  const existingLayout = JSON.stringify({ folders: [], loose: ['local/user-existing'] })
  const withExisting = runPreload({
    profileRoot: existingRoot,
    storage: { [identity.CANONICAL_FOLDER_KEY]: existingLayout }
  })
  assert.equal(withExisting.store.get(identity.CANONICAL_FOLDER_KEY), existingLayout)
  assert.equal(withExisting.consumeCalls.length, 1)
  assert.equal(seedModule.hasConsumedMarker(existingRoot), true)

  const invalidLayoutRoot = tempDir(t, 'preload-invalid-existing-')
  seedModule.writeSeedFile(invalidLayoutRoot, raw)
  const withInvalidExisting = runPreload({
    profileRoot: invalidLayoutRoot,
    storage: { [identity.CANONICAL_FOLDER_KEY]: '{not-json-user-owned' }
  })
  assert.equal(
    withInvalidExisting.store.get(identity.CANONICAL_FOLDER_KEY),
    '{not-json-user-owned'
  )
  assert.equal(withInvalidExisting.consumeCalls.length, 1)
})

test('preload ignores bad seeds, wrong renderer paths, subframes and missing seeds without writing or consuming', (t) => {
  const badRoot = tempDir(t, 'preload-bad-')
  const seedPath = join(badRoot, identity.SEED_FILE)
  writeFileSync(
    seedPath,
    JSON.stringify({ version: 1, raw: seedRaw(), seedHash: 'f'.repeat(64) })
  )
  const bad = runPreload({ profileRoot: badRoot, storage: {} })
  assert.equal(bad.store.has(identity.CANONICAL_FOLDER_KEY), false)
  assert.equal(bad.consumeCalls.length, 0)
  assert.equal(seedModule.hasConsumedMarker(badRoot), false)

  const wrongPathRoot = tempDir(t, 'preload-path-')
  seedModule.writeSeedFile(wrongPathRoot, seedRaw())
  const wrongPath = runPreload({
    profileRoot: wrongPathRoot,
    storage: {},
    pathname: '/opt/preview/out/preload/index.js'
  })
  assert.equal(wrongPath.getCalls.length, 0)
  assert.equal(wrongPath.consumeCalls.length, 0)
  assert.equal(wrongPath.store.has(identity.CANONICAL_FOLDER_KEY), false)

  const subframe = runPreload({
    profileRoot: wrongPathRoot,
    storage: {},
    topSelf: false
  })
  assert.equal(subframe.getCalls.length, 0)
  assert.equal(subframe.store.has(identity.CANONICAL_FOLDER_KEY), false)

  const missingRoot = tempDir(t, 'preload-missing-')
  const missing = runPreload({ profileRoot: missingRoot, storage: {} })
  assert.equal(missing.getCalls.length, 1)
  assert.equal(missing.consumeCalls.length, 0)
  assert.equal(missing.store.has(identity.CANONICAL_FOLDER_KEY), false)
  assert.equal(existsSync(join(missingRoot, identity.SEED_CONSUMED_FILE)), false)
})
