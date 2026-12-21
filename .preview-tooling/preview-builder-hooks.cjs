'use strict'

const { createHash } = require('node:crypto')
const {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} = require('node:fs')
const { basename, join } = require('node:path')
const identity = require('./preview-identity.cjs')

const NSIS_GUID_NAMESPACE = '50e065bc-3134-11e6-9bab-38c9862bdaf3'
const UPDATE_FILE_PATTERN =
  /^(?:app-update\.ya?ml|latest(?:[-_.][A-Za-z0-9_.-]+)?\.(?:ya?ml|json)|preview-update[^/\\]*\.json)$/i
const STAGED_MAIN_MARKERS = [
  'out/main/preview-entry.cjs',
  'out/main/preview-runtime-guard.cjs',
  'out/main/preview-identity.cjs',
  'out/main/preview-import.cjs',
  'out/main/preview-folder-seed.cjs'
]

function computeNsisGuid(appId) {
  const namespace = Buffer.from(NSIS_GUID_NAMESPACE.replace(/-/g, ''), 'hex')
  if (namespace.length !== 16) {
    throw new Error('Invalid NSIS GUID namespace')
  }
  const bytes = createHash('sha1').update(namespace).update(appId, 'utf8').digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function findUpdateArtifacts(root, output = []) {
  if (!existsSync(root)) {
    return output
  }
  const stats = lstatSync(root)
  if (stats.isSymbolicLink()) {
    return output
  }
  if (stats.isFile()) {
    if (UPDATE_FILE_PATTERN.test(basename(root)) || root.toLowerCase().endsWith('.blockmap')) {
      output.push(root)
    }
    return output
  }
  if (!stats.isDirectory()) {
    return output
  }
  for (const entry of readdirSync(root)) {
    if (entry === 'node_modules' || entry === 'app.asar.unpacked') {
      continue
    }
    findUpdateArtifacts(join(root, entry), output)
  }
  return output
}

function assertNoUpdateArtifacts(root) {
  const artifacts = findUpdateArtifacts(root)
  if (artifacts.length > 0) {
    throw new Error(`Forbidden update artifacts found:\n${artifacts.join('\n')}`)
  }
}

function stampUnpackedPackageVersion(resourcesDir, version) {
  identity.assertPreviewVersion(version, identity.BASELINE_VERSION)
  const packagePath = join(resourcesDir, 'app.asar.unpacked', 'out', 'package.json')
  if (!existsSync(packagePath) || lstatSync(packagePath).isSymbolicLink()) {
    throw new Error(`Missing unpacked package boundary: ${packagePath}`)
  }
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
  const temporary = `${packagePath}.preview-stamp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(temporary, `${JSON.stringify({ ...pkg, version }, null, 2)}\n`, 'utf8')
    renameSync(temporary, packagePath)
  } finally {
    rmSync(temporary, { force: true })
  }
  return packagePath
}

function readAsarFileList(asarPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const lead = Buffer.alloc(16)
    if (readSync(fd, lead, 0, 16, 0) !== 16) {
      throw new Error(`ASAR header is truncated: ${asarPath}`)
    }
    const jsonLength = lead.readUInt32LE(12)
    if (jsonLength <= 0 || jsonLength > 128 * 1024 * 1024) {
      throw new Error(`ASAR header length is invalid: ${jsonLength}`)
    }
    const headerBuffer = Buffer.alloc(jsonLength)
    if (readSync(fd, headerBuffer, 0, jsonLength, 16) !== jsonLength) {
      throw new Error(`ASAR header is incomplete: ${asarPath}`)
    }
    const header = JSON.parse(headerBuffer.toString('utf8'))
    const files = []
    const visit = (node, prefix) => {
      if (!node || typeof node !== 'object' || !node.files) {
        return
      }
      for (const [name, child] of Object.entries(node.files)) {
        const entry = prefix ? `${prefix}/${name}` : name
        if (child && typeof child === 'object' && child.files) {
          visit(child, entry)
        } else {
          files.push(entry)
        }
      }
    }
    visit(header, '')
    return files
  } finally {
    closeSync(fd)
  }
}

function readAsarFile(asarPath, entryPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const lead = Buffer.alloc(16)
    if (readSync(fd, lead, 0, 16, 0) !== 16) {
      throw new Error(`ASAR header is truncated: ${asarPath}`)
    }
    const jsonLength = lead.readUInt32LE(12)
    if (jsonLength <= 0 || jsonLength > 128 * 1024 * 1024) {
      throw new Error(`ASAR header length is invalid: ${jsonLength}`)
    }
    const headerBuffer = Buffer.alloc(jsonLength)
    if (readSync(fd, headerBuffer, 0, jsonLength, 16) !== jsonLength) {
      throw new Error(`ASAR header is incomplete: ${asarPath}`)
    }
    let node = JSON.parse(headerBuffer.toString('utf8'))
    for (const segment of entryPath.split('/')) {
      node = node?.files?.[segment]
    }
    if (
      !node ||
      typeof node.offset !== 'string' ||
      !Number.isInteger(node.size) ||
      node.size < 0 ||
      node.unpacked === true
    ) {
      throw new Error(`ASAR entry is missing or not packed: ${entryPath}`)
    }
    const baseOffset = 8 + lead.readUInt32LE(4)
    const content = Buffer.alloc(node.size)
    if (readSync(fd, content, 0, node.size, baseOffset + Number(node.offset)) !== node.size) {
      throw new Error(`ASAR entry is truncated: ${entryPath}`)
    }
    return content
  } finally {
    closeSync(fd)
  }
}

function assertPreviewResources(resourcesDir, { version = identity.VERSION, appOutDir } = {}) {
  assertNoUpdateArtifacts(resourcesDir)
  const executableDir = appOutDir || join(resourcesDir, '..')
  const expectedFiles = [
    join(executableDir, identity.EXECUTABLE_FILE),
    join(executableDir, `${identity.EXECUTABLE_NAME}_wer.dll`),
    join(resourcesDir, 'bin', 'orca.exe'),
    join(resourcesDir, 'preview', 'preview-folder-seed-preload.cjs'),
    join(resourcesDir, 'app.asar'),
    join(resourcesDir, 'app.asar.unpacked', 'out', 'package.json')
  ]
  for (const path of expectedFiles) {
    if (!existsSync(path) || lstatSync(path).isSymbolicLink()) {
      throw new Error(`Missing or unsafe packaged preview resource: ${path}`)
    }
  }
  const unpackedPackage = JSON.parse(
    readFileSync(join(resourcesDir, 'app.asar.unpacked', 'out', 'package.json'), 'utf8')
  )
  if (unpackedPackage.version !== version) {
    throw new Error(
      `Unpacked package version mismatch: ${String(unpackedPackage.version)} != ${version}`
    )
  }
  const asarFiles = new Set(readAsarFileList(join(resourcesDir, 'app.asar')))
  for (const entry of asarFiles) {
    const name = entry.slice(entry.lastIndexOf('/') + 1)
    if (UPDATE_FILE_PATTERN.test(name) || name.toLowerCase().endsWith('.blockmap')) {
      throw new Error(`Forbidden update artifact inside app.asar: ${entry}`)
    }
  }
  for (const marker of STAGED_MAIN_MARKERS) {
    if (!asarFiles.has(marker)) {
      throw new Error(`Packaged app.asar is missing staged preview module: ${marker}`)
    }
  }
  const asarPackage = JSON.parse(
    readAsarFile(join(resourcesDir, 'app.asar'), 'package.json').toString('utf8')
  )
  if (
    asarPackage.name !== identity.PACKAGE_NAME ||
    asarPackage.productName !== identity.PRODUCT_NAME ||
    asarPackage.version !== version ||
    asarPackage.main !== './out/main/preview-entry.cjs' ||
    asarPackage.orcaPreview?.updatesDisabled !== true
  ) {
    throw new Error(
      `Packaged app.asar package metadata mismatch: ${JSON.stringify({
        name: asarPackage.name,
        productName: asarPackage.productName,
        version: asarPackage.version,
        main: asarPackage.main,
        updatesDisabled: asarPackage.orcaPreview?.updatesDisabled
      })}`
    )
  }
  return {
    executable: identity.EXECUTABLE_FILE,
    werHelper: `${identity.EXECUTABLE_NAME}_wer.dll`,
    nsisGuid: computeNsisGuid(identity.APP_ID),
    version
  }
}

module.exports = {
  NSIS_GUID_NAMESPACE,
  STAGED_MAIN_MARKERS,
  UPDATE_FILE_PATTERN,
  computeNsisGuid,
  findUpdateArtifacts,
  assertNoUpdateArtifacts,
  stampUnpackedPackageVersion,
  readAsarFileList,
  readAsarFile,
  assertPreviewResources
}
