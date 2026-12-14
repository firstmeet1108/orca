const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { copyFile, readFile, readdir, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { artifactName, manifestName, platforms, validateManifest, versionParts } = require('./preview-update.cjs')

async function main() {
  const [directory, version, head, license] = process.argv.slice(2)
  if (!directory || !versionParts(version) || !/^[a-f0-9]{40}$/.test(head) || !license) {
    throw new Error('Usage: node verify-preview-release.cjs <artifact-directory> <version> <source-sha> <source-license>')
  }

  const artifacts = resolve(directory)
  const manifests = []
  const assets = []
  const checksums = []
  for (const platform of Object.keys(platforms)) {
    const folder = join(artifacts, platform)
    const packageName = artifactName(version, platform)
    const metadataName = manifestName(platform)
    const entries = await readdir(folder, { withFileTypes: true })
    if (entries.length !== 2 ||
        !entries.some((entry) => entry.name === packageName && entry.isFile()) ||
        !entries.some((entry) => entry.name === metadataName && entry.isFile())) {
      throw new Error(`Unexpected files in the ${platform} Actions artifact`)
    }
    const metadataPath = join(folder, metadataName)
    const metadata = await readFile(metadataPath)
    const manifest = validateManifest(JSON.parse(metadata), version, platform)
    if (manifest.head !== head || metadata.length > 8192) {
      throw new Error(`Unexpected source or manifest size for ${platform}`)
    }
    const packagePath = join(folder, packageName)
    const sha256 = createHash('sha256')
    const sha512 = createHash('sha512')
    let size = 0
    for await (const part of createReadStream(packagePath)) {
      size += part.length
      sha256.update(part)
      sha512.update(part)
    }
    if (size !== manifest.size || sha256.digest('hex') !== manifest.sha256 ||
        sha512.digest('base64') !== manifest.sha512) {
      throw new Error(`Size or digest mismatch for ${packageName}`)
    }
    checksums.push(`${manifest.sha256}  ${packageName}`)
    checksums.push(`${createHash('sha256').update(metadata).digest('hex')}  ${metadataName}`)
    assets.push(packagePath, metadataPath)
    manifests.push(manifest)
  }

  const licensePath = join(artifacts, 'ORCA-LICENSE.txt')
  const checksumsPath = join(artifacts, 'SHA256SUMS.txt')
  await copyFile(license, licensePath)
  await writeFile(checksumsPath, checksums.join('\n') + '\n')
  assets.push(checksumsPath, licensePath)
  console.log(JSON.stringify({ version, head, assets, manifests }, null, 2))
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
