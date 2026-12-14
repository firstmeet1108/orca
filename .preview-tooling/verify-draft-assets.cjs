const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { readFile, stat } = require('node:fs/promises')
const { basename } = require('node:path')

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

async function main() {
  const [evidencePath, releasePath, expectedTag] = process.argv.slice(2)
  assert.ok(evidencePath && releasePath && expectedTag, 'Usage: verify-draft-assets <evidence> <release> <tag>')
  const evidence = JSON.parse((await readFile(evidencePath, 'utf8')).replace(/^\uFEFF/, ''))
  const release = JSON.parse((await readFile(releasePath, 'utf8')).replace(/^\uFEFF/, ''))
  assert.equal(release.tagName, expectedTag)
  assert.equal(release.isDraft, true)
  assert.equal(release.assets.length, evidence.assets.length)

  for (const path of evidence.assets) {
    const name = basename(path)
    const asset = release.assets.find((entry) => entry.name === name)
    assert.ok(asset, `Missing draft asset ${name}`)
    assert.equal(asset.state, 'uploaded', name)
    assert.equal(asset.size, (await stat(path)).size, name)
    assert.equal(asset.digest, `sha256:${await sha256(path)}`, name)
    console.log(`${name} uploaded, ${asset.size} bytes, ${asset.digest}`)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
