const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { test } = require('node:test')
const { artifactName, findPreviewUpdate, manifestName, releaseApi, releaseDownloads, tagPrefix } =
  require('./preview-update.cjs')

const platform = 'windows-x64'
const installed = '1.4.302-preview.9'
const available = '1.4.302-preview.10'
const content = Buffer.from('installer fixture')
const checksum = (data, algorithm = 'sha256', encoding = 'hex') =>
  createHash(algorithm).update(data).digest(encoding)

function release(version, overrides = {}) {
  const tag_name = `${tagPrefix}${version}`
  const asset = (name, body) => ({
    name,
    state: 'uploaded',
    size: body.length,
    digest: `sha256:${checksum(body)}`,
    browser_download_url: `${releaseDownloads}/${tag_name}/${name}`
  })
  const name = artifactName(version, platform)
  const body = Buffer.from(JSON.stringify({
    version,
    platform,
    head: 'a'.repeat(40),
    daemonProtocolVersion: 10,
    name,
    size: content.length,
    kind: 'nsis',
    sha256: checksum(content),
    sha512: checksum(content, 'sha512', 'base64'),
    ...overrides
  }))
  return {
    tag_name,
    draft: false,
    prerelease: true,
    assets: [asset(name, content), asset(manifestName(platform), body)],
    body
  }
}

function lookup(releases, manifestResponse) {
  return findPreviewUpdate({
    currentVersion: installed,
    platform,
    fetch: async (url) => {
      if (url === `${releaseApi}?per_page=30`) {
        return Response.json(releases)
      }
      const entry = releases.find(({ assets }) =>
        assets?.some(({ browser_download_url }) => browser_download_url === url))
      assert.ok(entry, `The updater requested an unexpected URL: ${url}`)
      return new Response(manifestResponse ?? entry.body)
    }
  })
}

test('chooses a newer fork preview for the running platform by version', async () => {
  const draft = { ...release('1.4.302-preview.12'), draft: true }
  const stable = { ...release('1.4.302-preview.11'), prerelease: false }
  const incomplete = { ...release('1.4.303-preview.1'), assets: [] }
  const next = await lookup([draft, stable, incomplete, release(installed), release(available)])
  assert.equal(next.version, available)
  assert.equal(next.url, `${releaseDownloads}/${tagPrefix}${available}/${artifactName(available, platform)}`)
  assert.equal(await lookup([release(installed), release('1.4.301-preview.99')]), null)
})

test('rejects a changed manifest, installer digest, or cross-repository URL', async () => {
  await assert.rejects(lookup([release(available)], Buffer.from('tampered')), /manifest checksum/)
  await assert.rejects(lookup([release(available, { sha256: 'f'.repeat(64) })]), /installer checksum/)
  const foreign = release(available)
  foreign.assets[0].browser_download_url = foreign.assets[0].browser_download_url
    .replace('firstmeet1108', 'stablyai')
  await assert.rejects(lookup([foreign]), /invalid metadata/)
})
