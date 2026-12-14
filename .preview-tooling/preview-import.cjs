const { createHash } = require('node:crypto')
const {
  copyFileSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} = require('node:fs')
const { dirname, isAbsolute, join, relative, resolve, sep } = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const profileIndexName = 'orca-profile-index.json'
const localProfileId = 'local-default'
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const profileIdPattern = /^[a-z0-9][a-z0-9_-]{0,127}$/i
const uploadIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const profileDomains = ['bots', 'botsNewerAgents', 'botOrder', 'folderWorkspaces', 'ui']
const copiedBotFields = [
  'id', 'name', 'folder', 'folderWorkspaceId', 'agent', 'avatar', 'avatarColor',
  'avatarOutfit', 'paused', 'notifications', 'sidebarOrder', 'createdAt', 'updatedAt'
]

function fileStat(path) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return null
  }
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function list(value) {
  return Array.isArray(value) ? value.filter(record) : []
}

function pick(value, fields) {
  return Object.fromEntries(
    fields.filter((field) => Object.hasOwn(value, field)).map((field) => [field, value[field]])
  )
}

function readJson(path) {
  const stat = fileStat(path)
  if (!stat) {
    return null
  }
  if (!stat.isFile()) {
    throw new Error('Expected a regular profile file')
  }
  const value = JSON.parse(readFileSync(path, 'utf8'))
  if (!record(value)) {
    throw new Error('Invalid profile document')
  }
  return value
}

function fromDatabase(path, read) {
  if (!fileStat(path)?.isFile()) {
    throw new Error('Expected a regular profile database')
  }
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = fileStat(path + suffix)
    if (sidecar && !sidecar.isFile()) {
      throw new Error('Invalid SQLite sidecar')
    }
  }
  const database = new DatabaseSync(path, { readOnly: true, timeout: 1000 })
  try {
    database.exec('PRAGMA trusted_schema = OFF; BEGIN')
    return read(database)
  } finally {
    database.close()
  }
}

function readProfile(root) {
  const index = readJson(join(root, profileIndexName))
  if (!index) {
    return { state: readJson(join(root, 'orca-data.json')), activeId: localProfileId }
  }
  const active = list(index.profiles).find(({ id }) => id === index.activeProfileId)
  if (!active || typeof active.id !== 'string' || !profileIdPattern.test(active.id)) {
    throw new Error('Invalid active profile')
  }
  const profiles = join(root, 'profiles')
  const profile = join(profiles, active.id)
  if (!fileStat(profiles)?.isDirectory() || !fileStat(profile)?.isDirectory()) {
    throw new Error('Active profile directory is unavailable')
  }
  const statePath = join(profile, 'profile-state.db')
  if (!fileStat(statePath)) {
    if (fileStat(`${statePath}.authority`)) {
      throw new Error('Active profile database is missing')
    }
    return { state: readJson(join(profile, 'orca-data.json')), activeId: active.id }
  }
  const state = fromDatabase(statePath, (database) => {
    const placeholders = profileDomains.map(() => '?').join(',')
    const rows = database
      .prepare(`SELECT domain, payload, content_hash FROM profile_state_documents
                WHERE domain IN (${placeholders})`)
      .all(...profileDomains)
    return Object.fromEntries(rows.map(({ domain, payload, content_hash: hash }) => {
      if (createHash('sha256').update(payload).digest('hex') !== hash) {
        throw new Error('Profile document checksum mismatch')
      }
      return [domain, JSON.parse(payload)]
    }))
  })
  return { state, activeId: active.id }
}

function copyPrivateFile(source, destination) {
  if (fileStat(source)?.isFile()) {
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 })
    writeFileSync(destination, readFileSync(source), { mode: 0o600 })
  }
}

function copyMemory(source, destination) {
  if (!fileStat(source)?.isDirectory()) {
    return
  }
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) {
      continue
    }
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) {
      copyMemory(from, to)
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      copyPrivateFile(from, to)
    }
  }
}

function safeBot(bot) {
  return {
    ...pick(bot, copiedBotFields),
    hostId: 'local',
    slack: null,
    members: [],
    chatSessionId: null,
    lookAround: { on: false, every: 'every-4h', weekdaysOnly: true, focus: '' },
    tidyUp: { on: false }
  }
}

function localBots(value, workspaces) {
  return list(value).filter((bot) =>
    bot.hostId === 'local' &&
    typeof bot.folder === 'string' && slugPattern.test(bot.folder) &&
    typeof bot.id === 'string' && bot.id.length > 0 &&
    workspaces.has(bot.folderWorkspaceId)
  )
}

function hasTable(database, name) {
  return Boolean(database.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?"
  ).get(name))
}

function readLocalGroups(database, workspaces, ids) {
  const groups = new Map()
  if (!database || !hasTable(database, 'bot_groups')) {
    return groups
  }
  const localMembers = (members) => list(members).filter(({ botId }) => ids.has(botId))
  for (const row of database.prepare('SELECT id, record FROM bot_groups').iterate()) {
    const group = JSON.parse(row.record)
    if (
      !record(group) || group.id !== row.id || group.hostId !== 'local' ||
      typeof group.folder !== 'string' || !slugPattern.test(group.folder) ||
      !workspaces.has(group.folderWorkspaceId)
    ) {
      continue
    }
    const members = localMembers(group.members)
    const replyMode = group.replyMode?.kind === 'bot' && !members.some(
      ({ botId }) => botId === group.replyMode.botId
    ) ? { kind: 'mentions' } : group.replyMode
    groups.set(group.id, {
      ...pick(group, ['id', 'name', 'hostId', 'revision', 'folder', 'folderWorkspaceId', 'createdAt']),
      members,
      replyMode,
      threads: list(group.threads).map((thread) => ({
        ...pick(thread, ['id', 'createdAt', 'title']),
        members: localMembers(thread.members)
      }))
    })
  }
  return groups
}

function importImage(image, source, staging, target) {
  if (typeof image.path !== 'string' || !isAbsolute(image.path)) {
    return null
  }
  const directory = 'agent-session-attachments'
  const sourceStore = join(source, directory)
  const parts = relative(sourceStore, image.path).split(sep)
  const [uploadId, name] = parts
  if (
    parts.length !== 2 || !uploadIdPattern.test(uploadId) || !name ||
    name === '..' || name.startsWith('.') ||
    !fileStat(sourceStore)?.isDirectory() ||
    !fileStat(join(sourceStore, uploadId))?.isDirectory()
  ) {
    return null
  }
  const sourceFile = join(sourceStore, uploadId, name)
  const stat = fileStat(sourceFile)
  if (!stat?.isFile()) {
    return null
  }
  const stagedFile = join(staging, directory, uploadId, name)
  mkdirSync(dirname(stagedFile), { recursive: true, mode: 0o700 })
  if (!fileStat(stagedFile)) {
    copyFileSync(sourceFile, stagedFile, constants.COPYFILE_EXCL)
  }
  return { path: join(target, directory, uploadId, name), name: image.name || name, bytes: stat.size }
}

function historicalTurn(turn) {
  const ended = Object.hasOwn(turn, 'reply') || turn.answer || turn.error || turn.outcome
  if (!ended) {
    return null
  }
  return pick(turn, [
    'operationId', 'botId', 'botName', 'avatar', 'avatarColor', 'avatarOutfit', 'agent',
    'sessionId', 'error', 'failure', 'revoked', 'reply', 'outcome', 'durationMs', 'answer'
  ])
}

function writeGroupHistory({ database, groups, source, staging, target }) {
  if (!database || groups.size === 0) {
    return 0
  }
  const destination = new DatabaseSync(join(staging, 'orchestration.db'))
  try {
    destination.exec(`
      CREATE TABLE bot_groups (id TEXT PRIMARY KEY, record TEXT NOT NULL);
      CREATE TABLE bot_group_messages (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        group_id TEXT NOT NULL, record TEXT NOT NULL
      );
      CREATE TABLE bot_group_sidebar (group_id TEXT PRIMARY KEY, sidebar_order INTEGER, latest TEXT);
      BEGIN;
    `)
    const saveGroup = destination.prepare('INSERT INTO bot_groups VALUES (?, ?)')
    for (const group of groups.values()) {
      saveGroup.run(group.id, JSON.stringify(group))
    }
    if (hasTable(database, 'bot_group_sidebar')) {
      const saveSidebar = destination.prepare('INSERT INTO bot_group_sidebar VALUES (?, ?, ?)')
      for (const row of database.prepare(
        'SELECT group_id, sidebar_order, latest FROM bot_group_sidebar'
      ).iterate()) {
        if (groups.has(row.group_id)) {
          saveSidebar.run(row.group_id, row.sidebar_order, row.latest)
        }
      }
    }
    let count = 0
    if (hasTable(database, 'bot_group_messages')) {
      const saveMessage = destination.prepare('INSERT INTO bot_group_messages VALUES (?, ?, ?, ?)')
      for (const row of database.prepare(
        'SELECT sequence, id, group_id, record FROM bot_group_messages ORDER BY sequence'
      ).iterate()) {
        if (!groups.has(row.group_id)) {
          continue
        }
        const message = JSON.parse(row.record)
        const images = list(message.images)
          .map((image) => importImage(image, source, staging, target))
          .filter(Boolean)
        const saved = {
          ...pick(message, ['threadId', 'author', 'text', 'createdAt', 'rootRequestId', 'rootSequence']),
          id: row.id,
          groupId: row.group_id,
          sequence: row.sequence,
          images,
          turns: list(message.turns).map(historicalTurn).filter(Boolean)
        }
        saveMessage.run(row.sequence, row.id, row.group_id, JSON.stringify(saved))
        count += 1
      }
    }
    destination.exec('COMMIT')
    return count
  } finally {
    destination.close()
  }
}

function writeProfile(staging, state, sourceBots, target, database = null) {
  const timestamp = Date.now()
  const ownedWorkspaces = new Map(
    list(state.folderWorkspaces).filter(({ connectionId }) => !connectionId)
      .map((workspace) => [workspace.id, workspace])
  )
  const bots = localBots(state.bots, ownedWorkspaces)
  const newerBots = localBots(state.botsNewerAgents, ownedWorkspaces)
  const importedBots = [...bots, ...newerBots]
  const ids = new Set(importedBots.map(({ id }) => id))
  const groups = readLocalGroups(database, ownedWorkspaces, ids)
  const targetBots = join(target, 'bots')
  const botProjectId = 'preview-imported-bot-homes'
  const homes = [...new Map([...importedBots, ...groups.values()].map(
    (entry) => [entry.folderWorkspaceId, entry]
  )).values()]
  const folderWorkspaces = homes.map((bot) => {
    const workspace = ownedWorkspaces.get(bot.folderWorkspaceId)
    const source = join(sourceBots, bot.folder)
    const destination = join(staging, 'bots', bot.folder)
    mkdirSync(destination, { recursive: true, mode: 0o700 })
    if (fileStat(sourceBots)?.isDirectory() && fileStat(source)?.isDirectory()) {
      for (const name of ['SOUL.md', 'MEMORY.md']) {
        copyPrivateFile(join(source, name), join(destination, name))
      }
      copyMemory(join(source, 'memory'), join(destination, 'memory'))
    }
    return {
      ...pick(workspace, ['id', 'sortOrder', 'manualOrder', 'createdAt', 'updatedAt']),
      projectGroupId: botProjectId,
      folderPath: join(targetBots, bot.folder),
      name: bot.name,
      connectionId: null,
      linkedTask: null,
      isArchived: false,
      isPinned: false,
      isUnread: false,
      comment: '',
      lastActivityAt: timestamp,
      createdWithAgent: bot.agent
    }
  })
  const ui = record(state.ui) ? state.ui : {}
  const seed = {
    schemaVersion: 1,
    bots: bots.map(safeBot),
    botsNewerAgents: newerBots.map(safeBot),
    botOrder: Array.isArray(state.botOrder) ? state.botOrder.filter((id) => ids.has(id)) : [],
    folderWorkspaces,
    projectGroups: homes.length === 0 ? [] : [{
      id: botProjectId,
      name: 'Bots',
      parentPath: targetBots,
      parentGroupId: null,
      createdFrom: 'manual',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: timestamp,
      updatedAt: timestamp
    }],
    ui: pick(ui, ['botSidebarView', 'botSidebarFolders'])
  }
  const profile = join(staging, 'profiles', localProfileId)
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  writeFileSync(join(profile, 'orca-data.json'), JSON.stringify(seed), { mode: 0o600 })
  writeFileSync(join(staging, profileIndexName), JSON.stringify({
    schemaVersion: 1,
    activeProfileId: localProfileId,
    profiles: [{
      id: localProfileId,
      name: 'Imported from Orca',
      kind: 'local',
      avatar: { kind: 'initials', initials: 'O', color: 'neutral' },
      createdAt: timestamp,
      updatedAt: timestamp,
      lastOpenedAt: timestamp
    }]
  }), { mode: 0o600 })
  return { botCount: importedBots.length, groups }
}

function importStableBots({ appData, home, target }) {
  if (fileStat(target)) {
    if (fileStat(target).isDirectory()) {
      return { status: 'existing' }
    }
    throw new Error('Preview data location is not a directory')
  }
  const source = ['orca', 'Orca'].map((name) => join(appData, name)).find((path) =>
    fileStat(path)?.isDirectory() &&
    (fileStat(join(path, profileIndexName)) || fileStat(join(path, 'orca-data.json')))
  )
  if (!source || resolve(source).toLowerCase() === resolve(target).toLowerCase()) {
    return { status: 'no-source' }
  }
  const { state, activeId } = readProfile(source)
  if (!state) {
    return { status: 'no-source' }
  }
  const staging = mkdtempSync(join(dirname(target), '.orca-preview-import-'))
  try {
    const profile = join(source, 'profiles', activeId)
    const stateRoot = activeId === localProfileId ? source : profile
    const orchestration = join(stateRoot, 'orchestration.db')
    const write = (database) => {
      const { botCount, groups } = writeProfile(staging, state, join(home, '.orca', 'bots'), target, database)
      const messageCount = writeGroupHistory({ database, groups, source: stateRoot, staging, target })
      return { status: 'imported', botCount, groupCount: groups.size, messageCount }
    }
    const result = fileStat(orchestration) ? fromDatabase(orchestration, write) : write(null)
    if (fileStat(target)) {
      return { status: 'existing' }
    }
    renameSync(staging, target)
    return result
  } finally {
    if (fileStat(staging)) {
      rmSync(staging, { recursive: true, force: true })
    }
  }
}

module.exports = { importStableBots }
