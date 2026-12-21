'use strict'

const {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} = require('node:fs')
const { dirname, isAbsolute, join, relative, resolve } = require('node:path')
const identity = require('./preview-identity.cjs')
const { findUpdateArtifacts } = require('./preview-builder-hooks.cjs')

const MAIN_MODULES = [
  'preview-entry.cjs',
  'preview-runtime-guard.cjs',
  'preview-identity.cjs',
  'preview-import.cjs',
  'preview-folder-seed.cjs'
]
const PRELOAD_MODULE = 'preview-folder-seed-preload.cjs'

function assertNoSymlink(path, label) {
  if (!existsSync(path)) {
    return
  }
  if (lstatSync(path).isSymbolicLink()) {
    throw new Error(`${label} must not be a symbolic link: ${path}`)
  }
}

function assertInside(root, path, label) {
  const rel = relative(resolve(root), resolve(path))
  if (!rel || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error(`${label} escapes workspace: ${path}`)
  }
}

function parseArgs(argv) {
  const options = {
    version: identity.VERSION,
    commit: '',
    repo: process.cwd()
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--version' || arg === '--commit' || arg === '--repo') {
      const value = argv[index + 1]
      if (!value) {
        throw new Error(`Missing value for ${arg}`)
      }
      index += 1
      if (arg === '--version') options.version = value
      if (arg === '--commit') options.commit = value
      if (arg === '--repo') options.repo = value
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return options
}

function stagePreviewRuntime(options) {
  const repoRoot = resolve(options.repo || process.cwd())
  const version = options.version || identity.VERSION
  identity.assertPreviewVersion(version, identity.BASELINE_VERSION)
  if (version !== identity.VERSION) {
    throw new Error(`Staging is pinned to ${identity.VERSION}, got ${version}`)
  }
  const commit = options.commit || ''
  identity.assertCommit(commit)
  if (options.verifyGitHead !== false) {
    const { execFileSync } = require('node:child_process')
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8'
    }).trim()
    if (head !== commit) {
      throw new Error(`Expected HEAD ${commit}, found ${head}`)
    }
  }
  const rootPackagePath = join(repoRoot, 'package.json')
  const rootPackage = JSON.parse(readFileSync(rootPackagePath, 'utf8'))
  if (rootPackage.name !== identity.PACKAGE_NAME || rootPackage.version !== version) {
    throw new Error(
      `Run prepare-preview-build first; root package is ${rootPackage.name}@${rootPackage.version}`
    )
  }
  const toolingDir = join(repoRoot, '.preview-tooling')
  const outDir = join(repoRoot, 'out')
  const outMainDir = join(outDir, 'main')
  const outPackagePath = join(outDir, 'package.json')
  for (const required of [
    join(outMainDir, 'index.js'),
    join(outDir, 'cli', 'index.js'),
    outPackagePath
  ]) {
    if (!existsSync(required) || lstatSync(required).isSymbolicLink()) {
      throw new Error(`Missing or unsafe build output: ${required}`)
    }
  }
  const outPackage = JSON.parse(readFileSync(outPackagePath, 'utf8'))
  if (![identity.BASELINE_VERSION, version].includes(outPackage.version)) {
    throw new Error(`Unexpected out/package.json version: ${String(outPackage.version)}`)
  }
  for (const moduleName of MAIN_MODULES) {
    const source = join(toolingDir, moduleName)
    if (!existsSync(source) || lstatSync(source).isSymbolicLink() || !lstatSync(source).isFile()) {
      throw new Error(`Preview runtime module is missing or not a regular file: ${source}`)
    }
  }
  const preloadSource = join(toolingDir, PRELOAD_MODULE)
  if (!existsSync(preloadSource) || lstatSync(preloadSource).isSymbolicLink()) {
    throw new Error(`Preview preload is missing or unsafe: ${preloadSource}`)
  }

  const resourcesDir = join(repoRoot, 'resources')
  const previewResources = join(resourcesDir, 'preview')
  assertInside(repoRoot, previewResources, 'Preview resource directory')
  assertNoSymlink(resourcesDir, 'Resources directory')
  assertNoSymlink(previewResources, 'Preview resource directory')
  assertNoSymlink(outMainDir, 'out/main directory')
  const updateArtifacts = [
    ...findUpdateArtifacts(outDir),
    ...findUpdateArtifacts(resourcesDir)
  ]
  if (updateArtifacts.length > 0) {
    throw new Error(`Refusing to stage with update artifacts present:\n${updateArtifacts.join('\n')}`)
  }

  for (const moduleName of MAIN_MODULES) {
    const destination = join(outMainDir, moduleName)
    assertNoSymlink(destination, `Staged module ${moduleName}`)
    copyFileSync(join(toolingDir, moduleName), destination)
  }
  mkdirSync(resourcesDir, { recursive: true })
  rmSync(previewResources, { recursive: true, force: true })
  mkdirSync(previewResources, { recursive: true })
  copyFileSync(preloadSource, join(previewResources, PRELOAD_MODULE))

  const stampedPackage = { ...outPackage, version }
  const tempPackage = `${outPackagePath}.preview-stage-${process.pid}-${Date.now()}`
  try {
    writeFileSync(tempPackage, `${JSON.stringify(stampedPackage, null, 2)}\n`, 'utf8')
    renameSync(tempPackage, outPackagePath)
  } finally {
    rmSync(tempPackage, { force: true })
  }
  return {
    version,
    commit,
    stagedModules: MAIN_MODULES.map((name) => `out/main/${name}`),
    stagedPreload: `resources/preview/${PRELOAD_MODULE}`,
    stampedPackage: 'out/package.json'
  }
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = stagePreviewRuntime(options)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } catch (error) {
    process.stderr.write(`${error.stack || error.message}\n`)
    process.exitCode = 1
  }
}

module.exports = {
  MAIN_MODULES,
  PRELOAD_MODULE,
  parseArgs,
  stagePreviewRuntime
}
