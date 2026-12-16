const { createHash } = require('node:crypto')

const repository = 'firstmeet1108/orca'
const tagPrefix = 'bot-groups-preview-'
const releaseApi = `https://api.github.com/repos/${repository}/releases`
const releaseDownloads = `https://github.com/${repository}/releases/download`
const platforms = {
  'windows-x64': { extension: 'exe', kinds: ['nsis'] },
  'macos-arm64': { extension: 'zip', kinds: ['mac-archive', 'mac-signed'] },
  'macos-x64': { extension: 'zip', kinds: ['mac-archive', 'mac-signed'] }
}

function versionParts(version) {
  const match = /^((?:0|[1-9]\d*))\.((?:0|[1-9]\d*))\.((?:0|[1-9]\d*))-preview\.((?:0|[1-9]\d*))$/.exec(version)
  if (!match) {
    return null
  }
  const parts = match.slice(1).map(Number)
  return parts.every(Number.isSafeInteger) ? parts : null
}

function compareVersions(left, right) {
  const leftParts = versionParts(left)
  const rightParts = versionParts(right)
  if (!leftParts || !rightParts) {
    throw new Error('Invalid Bot Groups preview version')
  }
  for (const [index, part] of leftParts.entries()) {
    if (part !== rightParts[index]) {
      return Math.sign(part - rightParts[index])
    }
  }
  return 0
}

function artifactName(version, platform) {
  return `Orca-Bot-Groups-Preview-${version}-${platform}.${platforms[platform].extension}`
}

function manifestName(platform) {
  return `preview-update-${platform}.json`
}

function validateManifest(manifest, version, platform) {
  const { name, size, sha512, sha256, head, daemonProtocolVersion, kind } = manifest ?? {}
  if (
    !versionParts(version) ||
    manifest?.version !== version ||
    manifest?.platform !== platform ||
    !Object.hasOwn(platforms, platform) ||
    !platforms[platform].kinds.includes(kind) ||
    name !== artifactName(version, platform) ||
    !Number.isSafeInteger(size) || size <= 0 ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !/^[A-Za-z0-9+/]{86}==$/.test(sha512) ||
    !/^[a-f0-9]{40}$/.test(head) ||
    !Number.isSafeInteger(daemonProtocolVersion) || daemonProtocolVersion <= 0 ||
    (kind === 'mac-signed' && !/^[A-Z0-9]{10}$/.test(manifest.teamId))
  ) {
    throw new Error(`Invalid ${platform} update metadata for ${version}`)
  }
  return manifest
}

function releaseAsset(release, name, base) {
  const matches = Array.isArray(release.assets)
    ? release.assets.filter((asset) => asset.name === name && asset.state === 'uploaded')
    : []
  if (matches.length !== 1) {
    return null
  }
  const [asset] = matches
  const url = `${base}/${release.tag_name}/${name}`
  if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest) || asset.browser_download_url !== url) {
    throw new Error(`GitHub returned invalid metadata for ${name}`)
  }
  return { ...asset, url }
}

async function findPreviewUpdate({
  currentVersion,
  platform,
  fetch,
  listing = releaseApi,
  downloads = releaseDownloads,
  teamId
}) {
  if (!versionParts(currentVersion) || !Object.hasOwn(platforms, platform)) {
    throw new Error('This build does not have a Bot Groups preview update channel')
  }
  const response = await fetch(`${listing}?per_page=30`, {
    headers: { accept: 'application/vnd.github+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) {
    throw new Error(`Could not check GitHub Releases (HTTP ${response.status})`)
  }
  const releases = await response.json()
  if (!Array.isArray(releases)) {
    throw new Error('GitHub returned an invalid release list')
  }
  const candidates = releases
    .filter((release) =>
      release.draft === false &&
      release.prerelease === true &&
      typeof release.tag_name === 'string' &&
      release.tag_name.startsWith(tagPrefix)
    )
    .map((release) => ({ release, version: release.tag_name.slice(tagPrefix.length) }))
    .filter(({ version }) => versionParts(version) && compareVersions(version, currentVersion) > 0)
    .sort((left, right) => compareVersions(right.version, left.version))

  for (const { release, version } of candidates) {
    const asset = releaseAsset(release, artifactName(version, platform), downloads)
    const metadata = releaseAsset(release, manifestName(platform), downloads)
    if (!asset || !metadata) {
      continue
    }
    if (!Number.isSafeInteger(metadata.size) || metadata.size <= 0 || metadata.size > 8192) {
      throw new Error(`Invalid manifest size for ${version}`)
    }
    const result = await fetch(metadata.url, { signal: AbortSignal.timeout(15000) })
    if (!result.ok) {
      throw new Error(`Could not read the ${version} update manifest (HTTP ${result.status})`)
    }
    const body = Buffer.from(await result.arrayBuffer())
    if (body.length !== metadata.size ||
        `sha256:${createHash('sha256').update(body).digest('hex')}` !== metadata.digest) {
      throw new Error(`GitHub manifest checksum mismatch for ${version}`)
    }
    const manifest = validateManifest(JSON.parse(body.toString('utf8')), version, platform)
    if (asset.size !== manifest.size || asset.digest !== `sha256:${manifest.sha256}`) {
      throw new Error(`GitHub installer checksum mismatch for ${version}`)
    }
    if (teamId && (manifest.kind !== 'mac-signed' || manifest.teamId !== teamId)) {
      continue
    }
    return {
      ...manifest,
      url: asset.url,
      releaseDate: release.published_at,
      releaseUrl: `https://github.com/${repository}/releases/tag/${release.tag_name}`
    }
  }
  return null
}

module.exports = {
  artifactName, compareVersions, findPreviewUpdate, manifestName,
  platforms, releaseApi, releaseDownloads, tagPrefix, validateManifest, versionParts
}
