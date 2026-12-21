'use strict'

const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const identity = require('./preview-identity.cjs')
const { applyPatches, validatePatches } = require('./preview-source-patches.cjs')

function parseArgs(argv) {
  const options = {
    version: identity.VERSION,
    baselineVersion: identity.BASELINE_VERSION,
    commit: '',
    dryRun: false,
    repo: process.cwd()
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dry-run') {
      options.dryRun = true
    } else if (arg === '--version' || arg === '--baseline-version' || arg === '--commit' || arg === '--repo') {
      const value = argv[index + 1]
      if (!value) {
        throw new Error(`Missing value for ${arg}`)
      }
      index += 1
      if (arg === '--version') options.version = value
      if (arg === '--baseline-version') options.baselineVersion = value
      if (arg === '--commit') options.commit = value
      if (arg === '--repo') options.repo = value
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return options
}

function verifyHead(repoRoot, expectedCommit) {
  const actual = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8'
  }).trim()
  identity.assertCommit(actual)
  if (actual !== expectedCommit) {
    throw new Error(`Expected HEAD ${expectedCommit}, found ${actual}`)
  }
}

function preparePreviewBuild(options) {
  const repoRoot = resolve(options.repo || process.cwd())
  const version = options.version || identity.VERSION
  const baselineVersion = options.baselineVersion || identity.BASELINE_VERSION
  const commit = options.commit || execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8'
  }).trim()
  identity.assertPreviewVersion(version, identity.BASELINE_VERSION)
  if (version !== identity.VERSION) {
    throw new Error(`This packaging line is pinned to ${identity.VERSION}, got ${version}`)
  }
  if (baselineVersion !== identity.BASELINE_VERSION) {
    throw new Error(`Expected baseline ${identity.BASELINE_VERSION}, got ${baselineVersion}`)
  }
  identity.assertCommit(commit)
  if (options.verifyGitHead !== false) {
    verifyHead(repoRoot, commit)
  }
  const packagePath = join(repoRoot, 'package.json')
  if (!existsSync(packagePath)) {
    throw new Error(`Missing root package.json under ${repoRoot}`)
  }
  const originalPackageText = readFileSync(packagePath, 'utf8')
  const pkg = JSON.parse(originalPackageText)
  const pristine = pkg.name === 'orca' && pkg.version === baselineVersion
  const alreadyPrepared = pkg.name === identity.PACKAGE_NAME && pkg.version === version
  if (!pristine && !alreadyPrepared) {
    throw new Error(
      `Refusing to prepare package ${String(pkg.name)}@${String(pkg.version)}; ` +
        `expected orca@${baselineVersion}`
    )
  }
  const patchValidation = validatePatches(repoRoot)
  if (!patchValidation.ok) {
    throw new Error(`Preview source patch validation failed:\n${patchValidation.errors.join('\n')}`)
  }
  if (options.dryRun) {
    return {
      dryRun: true,
      version,
      commit,
      packageWouldChange: pristine,
      wouldPatchFiles: patchValidation.changedFiles,
      alreadyPrepared
    }
  }
  const updatedPackage = {
    ...pkg,
    name: identity.PACKAGE_NAME,
    version
  }
  const packageContent = `${JSON.stringify(updatedPackage, null, 2)}\n`
  const packageTemp = `${packagePath}.preview-package-${process.pid}-${Date.now()}`
  let packageWritten = false
  try {
    if (pristine) {
      writeFileSync(packageTemp, packageContent, 'utf8')
      renameSync(packageTemp, packagePath)
      packageWritten = true
    }
    const patched = applyPatches(repoRoot)
    return {
      dryRun: false,
      version,
      commit,
      packageChanged: pristine,
      appliedFiles: patched.appliedFiles,
      alreadyAppliedFiles: patched.alreadyAppliedFiles
    }
  } catch (error) {
    if (packageWritten) {
      const rollbackTemp = `${packagePath}.preview-rollback-${process.pid}-${Date.now()}`
      writeFileSync(rollbackTemp, originalPackageText, 'utf8')
      renameSync(rollbackTemp, packagePath)
    }
    throw error
  } finally {
    rmSync(packageTemp, { force: true })
  }
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = preparePreviewBuild(options)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } catch (error) {
    process.stderr.write(`${error.stack || error.message}\n`)
    process.exitCode = 1
  }
}

module.exports = {
  parseArgs,
  verifyHead,
  preparePreviewBuild
}
