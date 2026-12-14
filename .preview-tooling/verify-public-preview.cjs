const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { basename, join } = require('node:path')
const {
  findPreviewUpdate,
  manifestName,
  platforms,
  releaseApi,
  releaseDownloads,
  tagPrefix,
  validateManifest
} = require('./preview-update.cjs')

async function hashStream(stream) {
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    sha256.update(chunk)
    sha512.update(chunk)
  }
  return { size, sha256: sha256.digest('hex'), sha512: sha512.digest('base64') }
}

async function fetchJson(url) {
  const response = await githubFetch(url, {
    headers: { accept: 'application/vnd.github+json' }
  })
  assert.ok(response.ok, `${url} returned HTTP ${response.status}`)
  return response.json()
}

function githubFetch(url, init = {}) {
  const headers = new Headers(init.headers)
  if (process.env.GH_TOKEN && new URL(url).hostname === 'api.github.com') {
    headers.set('authorization', `Bearer ${process.env.GH_TOKEN}`)
  }
  return fetch(url, {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(30_000)
  })
}

async function verifyAsset(release, file) {
  const name = basename(file)
  const matching = release.assets.filter((asset) => asset.name === name)
  assert.equal(matching.length, 1, `Expected exactly one public asset for ${name}`)
  const [asset] = matching
  const local = await hashStream(createReadStream(file))
  const url = `${releaseDownloads}/${release.tag_name}/${name}`
  assert.equal(asset.state, 'uploaded', name)
  assert.equal(asset.browser_download_url, url, name)
  assert.equal(asset.size, local.size, name)
  assert.equal(asset.digest, `sha256:${local.sha256}`, name)
  const response = await fetch(url, { signal: AbortSignal.timeout(360_000) })
  assert.ok(response.ok, `${name} returned HTTP ${response.status}`)
  const downloaded = await hashStream(response.body)
  assert.deepEqual(downloaded, local, name)
  console.log(`${name} HTTP ${response.status}, ${local.size} bytes, SHA-256 ${local.sha256}`)
}

async function main() {
  const previousVersion = process.argv[2]
  assert.ok(previousVersion, 'Pass the previous public preview version')
  const evidence = await readFile(join(__dirname, 'verified-assets.json'), 'utf8')
  const { version, head, assets, manifests } = JSON.parse(evidence.replace(/^\uFEFF/, ''))
  assert.equal(assets.length, 8)
  const tag = `${tagPrefix}${version}`
  const releases = await fetchJson(`${releaseApi}?per_page=30`)
  const index = releases.findIndex((release) => release.tag_name === tag)
  assert.equal(index, 0, `${tag} is not first in the public Releases list`)
  const release = releases[index]
  assert.equal(release.draft, false)
  assert.equal(release.prerelease, true)
  assert.equal(release.assets.length, assets.length)
  const gitApi = releaseApi.replace(/\/releases$/, '/git')
  const ref = await fetchJson(`${gitApi}/ref/tags/${tag}`)
  assert.equal(ref.object.type, 'commit')
  assert.equal(ref.object.sha, head)
  assert.ok(releases.some((entry) => entry.tag_name === `${tagPrefix}${previousVersion}`))
  console.log(`${tag} occupies public Releases position ${index + 1} and points to ${head}`)

  for (const platform of Object.keys(platforms)) {
    const previous = await fetchJson(
      `${releaseDownloads}/${tagPrefix}${previousVersion}/${manifestName(platform)}`
    )
    validateManifest(previous, previousVersion, platform)
    const update = await findPreviewUpdate({
      currentVersion: previousVersion,
      platform,
      fetch: githubFetch,
      teamId: previous.kind === 'mac-signed' ? previous.teamId : undefined
    })
    const expected = manifests.find((manifest) => manifest.platform === platform)
    assert.ok(update && expected, `Missing public update for ${platform}`)
    assert.equal(update.version, version, platform)
    assert.equal(update.head, head, platform)
    assert.equal(update.size, expected.size, platform)
    assert.equal(update.sha256, expected.sha256, platform)
    assert.equal(update.sha512, expected.sha512, platform)
    assert.equal(update.kind, expected.kind, platform)
    assert.equal(update.url, `${releaseDownloads}/${tag}/${expected.name}`, platform)
    console.log(`${platform} discovers ${previousVersion} → ${update.version}`)
  }

  const downloads = await Promise.allSettled(assets.map((asset) => verifyAsset(release, asset)))
  const errors = downloads.filter((result) => result.status === 'rejected')
  if (errors.length > 0) {
    throw new AggregateError(errors.map((result) => result.reason), 'Public asset checks failed')
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
