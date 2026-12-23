'use strict'

const { createHash } = require('node:crypto')
const {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync
} = require('node:fs')
const { basename, join, relative, resolve } = require('node:path')
const identity = require('./preview-identity.cjs')
const { findUpdateArtifacts } = require('./preview-builder-hooks.cjs')

function sha256Buffer(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function parseArgs(argv) {
  const options = {
    buildDir: '',
    license: '',
    out: '',
    version: identity.VERSION,
    arch: 'x64'
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (
      arg === '--build-dir' ||
      arg === '--license' ||
      arg === '--out' ||
      arg === '--version' ||
      arg === '--arch'
    ) {
      const value = argv[index + 1]
      if (!value) {
        throw new Error(`Missing value for ${arg}`)
      }
      index += 1
      if (arg === '--build-dir') {
        options.buildDir = value
      }
      if (arg === '--license') {
        options.license = value
      }
      if (arg === '--out') {
        options.out = value
      }
      if (arg === '--version') {
        options.version = value
      }
      if (arg === '--arch') {
        options.arch = value
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!options.buildDir || !options.license || !options.out) {
    throw new Error(
      `Usage: preview-release-assets.cjs --build-dir <dir> --license <LICENSE> --out <dir> [--version ${identity.VERSION}] [--arch x64]`
    )
  }
  return options
}

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child))
  return Boolean(rel) && rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../')
}

function packagePreviewRelease(options) {
  const version = options.version || identity.VERSION
  identity.assertPreviewVersion(version, identity.BASELINE_VERSION)
  if (version !== identity.VERSION || (options.arch || 'x64') !== 'x64') {
    throw new Error(`Expected ${identity.VERSION} x64, got ${version}/${String(options.arch)}`)
  }
  const buildDir = resolve(options.buildDir)
  const licensePath = resolve(options.license)
  const outDir = resolve(options.out)
  if (!existsSync(buildDir) || !lstatSync(buildDir).isDirectory()) {
    throw new Error(`Missing build output directory: ${buildDir}`)
  }
  if (isInside(buildDir, outDir) || isInside(outDir, buildDir)) {
    throw new Error(
      'Release asset output and electron-builder output must be independent directories'
    )
  }
  if (
    !existsSync(licensePath) ||
    lstatSync(licensePath).isSymbolicLink() ||
    !lstatSync(licensePath).isFile()
  ) {
    throw new Error(`License must be a regular file: ${licensePath}`)
  }
  if (basename(licensePath) !== 'LICENSE') {
    throw new Error(`License source must be named LICENSE: ${licensePath}`)
  }
  const rootEntries = readdirSync(buildDir, { withFileTypes: true })
  const rootExecutables = rootEntries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.exe'))
    .map((entry) => entry.name)
  if (rootExecutables.length !== 1 || rootExecutables[0] !== identity.INSTALLER_FILE) {
    throw new Error(
      `Expected exactly one root installer ${identity.INSTALLER_FILE}, found: ${rootExecutables.join(', ') || 'none'}`
    )
  }
  const updateArtifacts = findUpdateArtifacts(buildDir)
  if (updateArtifacts.length > 0) {
    throw new Error(`Update artifacts must not be published:\n${updateArtifacts.join('\n')}`)
  }
  const installerPath = join(buildDir, identity.INSTALLER_FILE)
  const installerStats = lstatSync(installerPath)
  if (installerStats.isSymbolicLink() || !installerStats.isFile() || installerStats.size < 1024) {
    throw new Error(`Installer is missing, empty, or unsafe: ${installerPath}`)
  }
  const installerBytes = readFileSync(installerPath)
  if (installerBytes[0] !== 0x4d || installerBytes[1] !== 0x5a) {
    throw new Error('Windows installer does not start with an MZ header')
  }
  const licenseBytes = readFileSync(licensePath)
  if (licenseBytes.length === 0) {
    throw new Error('LICENSE file is empty')
  }
  if (existsSync(outDir)) {
    const stats = lstatSync(outDir)
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(`Release output must be a real directory: ${outDir}`)
    }
    if (readdirSync(outDir).length > 0) {
      throw new Error(`Release output directory must be empty: ${outDir}`)
    }
  } else {
    mkdirSync(outDir, { recursive: true })
  }

  copyFileSync(installerPath, join(outDir, identity.INSTALLER_FILE))
  copyFileSync(licensePath, join(outDir, 'LICENSE'))
  const installerHash = sha256Buffer(installerBytes)
  const licenseHash = sha256Buffer(licenseBytes)
  writeFileSync(
    join(outDir, 'SHA256SUMS.txt'),
    `${installerHash}  ${identity.INSTALLER_FILE}\n${licenseHash}  LICENSE\n`,
    'utf8'
  )

  const outputEntries = readdirSync(outDir).sort()
  const expectedEntries = ['LICENSE', 'SHA256SUMS.txt', identity.INSTALLER_FILE].sort()
  if (JSON.stringify(outputEntries) !== JSON.stringify(expectedEntries)) {
    throw new Error(`Release output contains unexpected files: ${outputEntries.join(', ')}`)
  }
  if (sha256Buffer(readFileSync(join(outDir, identity.INSTALLER_FILE))) !== installerHash) {
    throw new Error('Installer copy hash changed')
  }
  if (sha256Buffer(readFileSync(join(outDir, 'LICENSE'))) !== licenseHash) {
    throw new Error('LICENSE copy bytes changed')
  }
  return {
    outputDir: outDir,
    files: [
      { name: identity.INSTALLER_FILE, sha256: installerHash, bytes: installerBytes.length },
      { name: 'LICENSE', sha256: licenseHash, bytes: licenseBytes.length },
      { name: 'SHA256SUMS.txt' }
    ]
  }
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = packagePreviewRelease(options)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } catch (error) {
    process.stderr.write(`${error.stack || error.message}\n`)
    process.exitCode = 1
  }
}

module.exports = {
  parseArgs,
  packagePreviewRelease,
  sha256Buffer
}
