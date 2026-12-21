'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const identity = require('./preview-identity.cjs')

const REPO_ROOT = join(__dirname, '..')

test('preview builder explicitly disables publishing and app-update.yml generation', () => {
  const previousCommit = process.env.ORCA_BUILD_COMMIT
  const previousVersion = process.env.ORCA_PREVIEW_VERSION
  process.env.ORCA_BUILD_COMMIT = '0123456789abcdef0123456789abcdef01234567'
  process.env.ORCA_PREVIEW_VERSION = identity.VERSION
  try {
    const config = require('./electron-builder.preview.cjs')
    assert.equal(config.publish, null)
    assert.equal(
      Object.prototype.hasOwnProperty.call(config, 'publish'),
      true,
      'publish: null must be an explicit own property'
    )
    assert.equal(Object.prototype.hasOwnProperty.call(config.win || {}, 'publish'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(config.nsis || {}, 'publish'), false)
    assert.equal(config.win?.target?.includes('nsis'), true)
  } finally {
    if (previousCommit === undefined) delete process.env.ORCA_BUILD_COMMIT
    else process.env.ORCA_BUILD_COMMIT = previousCommit
    if (previousVersion === undefined) delete process.env.ORCA_PREVIEW_VERSION
    else process.env.ORCA_PREVIEW_VERSION = previousVersion
    delete require.cache[require.resolve('./electron-builder.preview.cjs')]
  }
})

test('source verifier accepts publish: null and pins the publish and win.publish guards', () => {
  const commit = '0123456789abcdef0123456789abcdef01234567'
  const runVerifier = () => {
    const result = spawnSync(
      process.execPath,
      [
        join(__dirname, 'verify-preview-source.cjs'),
        '--require-nested-folders',
        '--commit',
        commit
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, ORCA_BUILD_COMMIT: commit, ORCA_PREVIEW_VERSION: identity.VERSION }
      }
    )
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    const report = JSON.parse(result.stdout.trim())
    assert.equal(report.ok, true, JSON.stringify(report.errors))
    return report
  }

  const report = runVerifier()
  assert.deepEqual(report.errors, [])

  const verifierSource = require('node:fs').readFileSync(
    join(__dirname, 'verify-preview-source.cjs'),
    'utf8'
  )
  assert.match(
    verifierSource,
    /if \(config\.publish !== null\) \{[\s\S]*?app-update\.yml/,
    'verifier must require publish: null'
  )
  assert.match(
    verifierSource,
    /hasOwnProperty\.call\(config\.win, 'publish'\)/,
    'verifier must forbid win.publish overrides'
  )
})
