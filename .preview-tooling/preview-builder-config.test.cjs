'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const identity = require('./preview-identity.cjs')
const { verifyBuilderConfig, verifyPreviewSource } = require('./verify-preview-source.cjs')

const REPO_ROOT = join(__dirname, '..')
const COMMIT = '0123456789abcdef0123456789abcdef01234567'

test('preview builder explicitly disables publishing and app-update.yml generation', () => {
  const previousCommit = process.env.ORCA_BUILD_COMMIT
  const previousVersion = process.env.ORCA_PREVIEW_VERSION
  process.env.ORCA_BUILD_COMMIT = COMMIT
  process.env.ORCA_PREVIEW_VERSION = identity.VERSION
  try {
    const config = require('./electron-builder.preview.cjs')
    assert.equal(config.publish, null)
    assert.equal(
      Object.hasOwn(config, 'publish'),
      true,
      'publish: null must be an explicit own property'
    )
    assert.equal(Object.hasOwn(config.win || {}, 'publish'), false)
    assert.equal(Object.hasOwn(config.nsis || {}, 'publish'), false)
    assert.equal(config.win?.target?.includes('nsis'), true)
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
    delete require.cache[require.resolve('./electron-builder.preview.cjs')]
  }
})

test('source verifier checks the real builder and rejects publish overrides', (context) => {
  const report = verifyPreviewSource({
    repo: REPO_ROOT,
    commit: COMMIT,
    requireNestedFolders: true
  })
  assert.deepEqual(report.errors, [])

  const directory = mkdtempSync(
    join(process.env.ORCA_PREVIEW_TEST_TEMP || tmpdir(), 'nested-preview-publish-')
  )
  const tooling = join(directory, '.preview-tooling')
  const configPath = join(tooling, 'electron-builder.preview.cjs')
  mkdirSync(tooling)
  const original = JSON.stringify(require.resolve('./electron-builder.preview.cjs'))
  const verify = (override) => {
    writeFileSync(configPath, `const config = require(${original})\nmodule.exports = ${override}\n`)
    const errors = []
    verifyBuilderConfig(errors, directory, COMMIT)
    return errors
  }
  context.after(() => {
    delete require.cache[configPath]
    unlinkSync(configPath)
    rmdirSync(tooling)
    rmdirSync(directory)
  })

  assert.deepEqual(verify('{ ...config, publish: undefined }'), [
    'builder config must explicitly set publish: null to suppress app-update.yml'
  ])
  assert.deepEqual(verify('{ ...config, win: { ...config.win, publish: null } }'), [
    'builder config must not override win.publish'
  ])
})
