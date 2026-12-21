'use strict'

const { createHash } = require('node:crypto')
const {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} = require('node:fs')
const { join } = require('node:path')
const identity = require('./preview-identity.cjs')

const MAX_SEED_BYTES = 256 * 1024
const MAX_FOLDERS = 500
const MAX_KEYS = 5000
const FOLDER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function folderKey(id) {
  return `folder:${id}`
}

function folderKeyId(key) {
  return typeof key === 'string' && key.startsWith('folder:') ? key.slice(7) : undefined
}

function recoverFolderParents(ids, links) {
  const parents = new Map()
  for (const [child, parent] of links) {
    if (!ids.has(child) || !ids.has(parent) || child === parent || parents.has(child)) {
      continue
    }
    let cursor = parent
    let cycle = false
    while (cursor !== undefined) {
      if (cursor === child) {
        cycle = true
        break
      }
      cursor = parents.get(cursor)
    }
    if (!cycle) {
      parents.set(child, parent)
    }
  }
  return parents
}

function sanitizeFolderIcon(icon) {
  if (typeof icon === 'string' && icon.trim().length > 0 && icon.length <= 200) {
    return icon
  }
  if (icon && typeof icon === 'object' && !Array.isArray(icon)) {
    const serialized = JSON.stringify(icon)
    if (serialized.length <= 2048 && !/[<>]/.test(serialized)) {
      return JSON.parse(serialized)
    }
  }
  return 'Layers'
}

function canonicalLayoutFromMirror(mirror, allowedBotIds) {
  const allowedBots = new Set(
    [...(allowedBotIds || [])].filter((id) => typeof id === 'string' && id.length > 0)
  )
  const source =
    mirror && typeof mirror === 'object' && !Array.isArray(mirror) ? mirror : { folders: [] }
  const rawFolders = Array.isArray(source.folders) ? source.folders.slice(0, MAX_FOLDERS) : []
  const candidates = []
  const ids = new Set()
  for (const raw of rawFolders) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      continue
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!FOLDER_ID_PATTERN.test(id) || ids.has(id) || !name || name.length > 200) {
      continue
    }
    ids.add(id)
    candidates.push({
      id,
      name,
      icon: sanitizeFolderIcon(raw.icon),
      folded: raw.folded === true,
      color: typeof raw.color === 'string' && raw.color.length <= 64 ? raw.color : undefined,
      parentId: typeof raw.parentId === 'string' ? raw.parentId : undefined,
      rawKeys: Array.isArray(raw.keys)
        ? raw.keys.filter((key) => typeof key === 'string' && key)
        : []
    })
  }
  const links = []
  const explicitParents = new Set()
  for (const candidate of candidates) {
    if (
      candidate.parentId !== undefined &&
      candidate.parentId !== candidate.id &&
      ids.has(candidate.parentId)
    ) {
      links.push([candidate.id, candidate.parentId])
      explicitParents.add(candidate.id)
    }
  }
  for (const candidate of candidates) {
    for (const key of candidate.rawKeys) {
      const childId = folderKeyId(key)
      if (
        childId !== undefined &&
        childId !== candidate.id &&
        ids.has(childId) &&
        !explicitParents.has(childId)
      ) {
        links.push([childId, candidate.id])
      }
    }
  }
  const parents = recoverFolderParents(ids, links)
  const childrenByParent = new Map()
  for (const candidate of candidates) {
    const parentId = parents.get(candidate.id)
    if (parentId !== undefined) {
      const children = childrenByParent.get(parentId)
      if (children) {
        children.push(candidate.id)
      } else {
        childrenByParent.set(parentId, [candidate.id])
      }
    }
  }
  const claimedBots = new Set()
  const folders = []
  for (const candidate of candidates) {
    const keys = []
    const claimedChildren = new Set()
    for (const key of candidate.rawKeys) {
      const childId = folderKeyId(key)
      if (childId !== undefined) {
        if (parents.get(childId) === candidate.id && !claimedChildren.has(childId)) {
          claimedChildren.add(childId)
          keys.push(folderKey(childId))
        }
      } else if (
        key.startsWith('local/') &&
        allowedBots.has(key.slice(6)) &&
        !claimedBots.has(key)
      ) {
        claimedBots.add(key)
        keys.push(key)
      }
    }
    for (const childId of childrenByParent.get(candidate.id) || []) {
      if (!claimedChildren.has(childId)) {
        claimedChildren.add(childId)
        keys.push(folderKey(childId))
      }
    }
    const folder = {
      id: candidate.id,
      name: candidate.name,
      icon: candidate.icon,
      folded: candidate.folded
    }
    if (candidate.color !== undefined) {
      folder.color = candidate.color
    }
    folder.keys = keys
    folders.push(folder)
  }
  const loose = []
  const claimedLoose = new Set()
  const rawLoose = Array.isArray(source.loose) ? source.loose : []
  for (const key of rawLoose) {
    if (typeof key !== 'string') {
      continue
    }
    const childId = folderKeyId(key)
    if (childId !== undefined) {
      if (ids.has(childId) && !parents.has(childId) && !claimedLoose.has(childId)) {
        claimedLoose.add(childId)
        loose.push(folderKey(childId))
      }
    } else if (key.startsWith('local/') && allowedBots.has(key.slice(6)) && !claimedBots.has(key)) {
      claimedBots.add(key)
      loose.push(key)
    }
  }
  for (const botId of allowedBotIds || []) {
    const key = `local/${botId}`
    if (typeof botId === 'string' && allowedBots.has(botId) && !claimedBots.has(key)) {
      claimedBots.add(key)
      loose.push(key)
    }
  }
  return { folders, loose }
}

function validateCanonicalLayout(raw) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_SEED_BYTES) {
    throw new Error('Canonical folder layout must be a bounded UTF-8 string')
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`Canonical folder layout is not valid JSON: ${error.message}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Canonical folder layout must be an object')
  }
  if (!Array.isArray(parsed.folders) || !Array.isArray(parsed.loose)) {
    throw new Error('Canonical folder layout requires folders and loose arrays')
  }
  if (parsed.folders.length > MAX_FOLDERS || parsed.loose.length > MAX_KEYS) {
    throw new Error('Canonical folder layout exceeds size limits')
  }
  const ids = new Set()
  let keyCount = parsed.loose.length
  for (const folder of parsed.folders) {
    if (!folder || typeof folder !== 'object' || Array.isArray(folder)) {
      throw new Error('Canonical folder entry must be an object')
    }
    if (!FOLDER_ID_PATTERN.test(folder.id || '') || ids.has(folder.id)) {
      throw new Error(`Canonical folder id is invalid or duplicated: ${String(folder.id)}`)
    }
    if (typeof folder.name !== 'string' || !folder.name.trim() || folder.name.length > 200) {
      throw new Error(`Canonical folder name is invalid: ${String(folder.name)}`)
    }
    if (
      !(
        (typeof folder.icon === 'string' && folder.icon.length > 0 && folder.icon.length <= 200) ||
        (folder.icon && typeof folder.icon === 'object' && !Array.isArray(folder.icon))
      )
    ) {
      throw new Error(`Canonical folder icon is invalid for ${folder.id}`)
    }
    if (folder.color !== undefined && typeof folder.color !== 'string') {
      throw new Error(`Canonical folder color is invalid for ${folder.id}`)
    }
    if (typeof folder.folded !== 'boolean') {
      throw new Error(`Canonical folder folded flag is invalid for ${folder.id}`)
    }
    if (!Array.isArray(folder.keys) || folder.keys.some((key) => typeof key !== 'string' || !key)) {
      throw new Error(`Canonical folder keys are invalid for ${folder.id}`)
    }
    keyCount += folder.keys.length
    ids.add(folder.id)
  }
  if (keyCount > MAX_KEYS) {
    throw new Error('Canonical folder layout has too many keys')
  }
  const localKeyPattern = /^local\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
  for (const key of [
    ...parsed.folders.flatMap((folder) => folder.keys),
    ...parsed.loose
  ]) {
    if (key.startsWith('folder:')) {
      if (!ids.has(key.slice(7))) {
        throw new Error(`Canonical folder key references an unknown folder: ${key}`)
      }
    } else if (!localKeyPattern.test(key)) {
      throw new Error(`Canonical folder key is not an imported local bot: ${key}`)
    }
  }
  return parsed
}

function seedPaths(profileRoot) {
  return {
    seedFile: join(profileRoot, identity.SEED_FILE),
    consumedFile: join(profileRoot, identity.SEED_CONSUMED_FILE)
  }
}

function serializeSeedFile(raw) {
  validateCanonicalLayout(raw)
  return `${JSON.stringify(
    { version: 1, raw, seedHash: sha256(raw) },
    null,
    2
  )}\n`
}

function hasConsumedMarker(profileRoot) {
  const { consumedFile } = seedPaths(profileRoot)
  if (!existsSync(consumedFile)) {
    return false
  }
  const stats = lstatSync(consumedFile)
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Preview seed marker must be a regular file: ${consumedFile}`)
  }
  return true
}

function readSeed(profileRoot) {
  const { seedFile } = seedPaths(profileRoot)
  if (!existsSync(seedFile)) {
    return { status: 'none' }
  }
  const stats = lstatSync(seedFile)
  if (stats.isSymbolicLink() || !stats.isFile()) {
    return { status: 'invalid', reason: 'Seed file must be a regular file' }
  }
  if (stats.size <= 0 || stats.size > MAX_SEED_BYTES * 2) {
    return { status: 'invalid', reason: 'Seed file size is outside allowed bounds' }
  }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(seedFile, 'utf8'))
  } catch {
    return { status: 'invalid', reason: 'Seed file is not valid JSON' }
  }
  if (
    !parsed ||
    parsed.version !== 1 ||
    typeof parsed.raw !== 'string' ||
    typeof parsed.seedHash !== 'string' ||
    sha256(parsed.raw) !== parsed.seedHash
  ) {
    return { status: 'invalid', reason: 'Seed hash or metadata does not match' }
  }
  try {
    validateCanonicalLayout(parsed.raw)
  } catch (error) {
    return { status: 'invalid', reason: error.message }
  }
  return { status: 'available', raw: parsed.raw, seedHash: parsed.seedHash }
}

function getSeedState(profileRoot) {
  try {
    if (hasConsumedMarker(profileRoot)) {
      return { status: 'consumed' }
    }
    return readSeed(profileRoot)
  } catch (error) {
    return { status: 'invalid', reason: error.message }
  }
}

function consumeSeed(profileRoot, seedHash) {
  const { consumedFile } = seedPaths(profileRoot)
  if (hasConsumedMarker(profileRoot)) {
    return { consumed: true, alreadyConsumed: true }
  }
  const seed = readSeed(profileRoot)
  if (seed.status !== 'available') {
    return { consumed: false, reason: `Seed is not available (${seed.status})` }
  }
  if (typeof seedHash !== 'string' || seedHash !== seed.seedHash) {
    return { consumed: false, reason: 'Seed hash mismatch' }
  }
  mkdirSync(profileRoot, { recursive: true })
  try {
    const fd = openSync(consumedFile, 'wx')
    try {
      writeFileSync(
        fd,
        `${JSON.stringify({ version: 1, seedHash, consumedAt: new Date().toISOString() })}\n`,
        'utf8'
      )
    } finally {
      closeSync(fd)
    }
    return { consumed: true, alreadyConsumed: false }
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      return { consumed: true, alreadyConsumed: true }
    }
    throw error
  }
}

function writeSeedFile(profileRoot, raw) {
  const { seedFile } = seedPaths(profileRoot)
  const content = serializeSeedFile(raw)
  const temporary = `${seedFile}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' })
    renameSync(temporary, seedFile)
  } finally {
    rmSync(temporary, { force: true })
  }
  return { seedFile, seedHash: sha256(raw) }
}

module.exports = {
  MAX_SEED_BYTES,
  sha256,
  folderKey,
  folderKeyId,
  recoverFolderParents,
  canonicalLayoutFromMirror,
  validateCanonicalLayout,
  seedPaths,
  serializeSeedFile,
  hasConsumedMarker,
  readSeed,
  getSeedState,
  consumeSeed,
  writeSeedFile
}
