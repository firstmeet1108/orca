const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { stat, writeFile } = require('node:fs/promises')
const { basename, dirname, join } = require('node:path')
const { manifestName, validateManifest } = require('./preview-update.cjs')

async function main() {
  const [path, platform, kind, teamId] = process.argv.slice(2)
  const name = basename(path)
  const { size } = await stat(path)
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  for await (const chunk of createReadStream(path)) {
    sha256.update(chunk)
    sha512.update(chunk)
  }
  const { daemonProtocolVersion } = require(join(
    process.cwd(), 'src/shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.json'
  ))
  const version = process.env.ORCA_LOCAL_BUILD_VERSION
  const manifest = validateManifest({
    version,
    head: process.env.ORCA_BUILD_COMMIT,
    platform,
    kind,
    ...(teamId && { teamId }),
    name,
    size,
    sha256: sha256.digest('hex'),
    sha512: sha512.digest('base64'),
    daemonProtocolVersion
  }, version, platform)
  await writeFile(join(dirname(path), manifestName(platform)), JSON.stringify(manifest, null, 2) + '\n')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
