'use strict'

const { createHash } = require('node:crypto')
const {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync
} = require('node:fs')
const { basename, dirname, isAbsolute, join, relative, resolve, sep } = require('node:path')
const identity = require('./preview-identity.cjs')
const {
  canonicalLayoutFromMirror,
  folderKeyId,
  writeSeedFile
} = require('./preview-folder-seed.cjs')

const BOT_AGENTS = new Set([
  'claude',
  'codex',
  'antigravity',
  'grok',
  'opencode',
  'omp',
  'pi',
  'cursor',
  'hermes',
  'copilot',
  'opencode2',
  'kimi',
  'kiro',
  'aug',
  'goose',
  'kilo',
  'mimo-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'dsh',
  'qoder-cn'
])
const PROFILE_STATE_SCHEMA_VERSION = 3
const REQUIRED_TABLES = {
  profile_state_meta: ['key', 'value'],
  profile_state_documents: [
    'domain',
    'payload',
    'domain_version',
    'revision',
    'updated_at',
    'content_hash'
  ],
  profile_state_automation_runs_meta: [
    'domain',
    'presence',
    'domain_version',
    'revision',
    'updated_at',
    'content_hash'
  ],
  profile_state_automation_runs: [
    'run_id',
    'ordinal',
    'payload',
    'content_hash',
    'revision',
    'updated_at'
  ]
}
const MAX_BOT_FILES = 200
const MAX_BOT_FILE_BYTES = 2 * 1024 * 1024
const MAX_BOT_TOTAL_BYTES = 10 * 1024 * 1024
const PROFILE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function samePath(left, right) {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child))
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return false
  }
  return true
}

function assertRegular(path, label) {
  const stats = lstatSync(path)
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${label} must be a regular file (symlinks are rejected): ${path}`)
  }
  return stats
}

function tryLstat(path) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

function fingerprintTree(root) {
  const rootStats = tryLstat(root)
  if (!rootStats) {
    return { path: root, exists: false }
  }
  const entries = []
  let total = 0
  const visit = (current, rel) => {
    const stats = lstatSync(current)
    if (stats.isSymbolicLink()) {
      entries.push({ rel, type: 'symlink', target: readlinkSync(current) })
      return
    }
    if (stats.isDirectory()) {
      entries.push({ rel, type: 'dir', mtimeMs: stats.mtimeMs })
      for (const name of readdirSync(current).sort()) {
        visit(join(current, name), rel ? `${rel}/${name}` : name)
      }
      return
    }
    if (stats.isFile()) {
      const bytes = readFileSync(current)
      total += bytes.length
      entries.push({
        rel,
        type: 'file',
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        sha256: sha256(bytes)
      })
      return
    }
    entries.push({ rel, type: 'other', mtimeMs: stats.mtimeMs })
  }
  visit(root, '')
  return { path: root, exists: true, total, entries }
}

function fingerprintFile(path, label) {
  const stats = tryLstat(path)
  if (!stats) {
    return { path, kind: label, exists: false }
  }
  if (stats.isSymbolicLink()) {
    return {
      path,
      kind: label,
      exists: true,
      type: 'symlink',
      target: readlinkSync(path),
      mtimeMs: stats.mtimeMs
    }
  }
  if (!stats.isFile()) {
    return { path, kind: label, exists: true, type: 'other', mtimeMs: stats.mtimeMs }
  }
  const bytes = readFileSync(path)
  return {
    path,
    kind: label,
    exists: true,
    type: 'file',
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    sha256: sha256(bytes)
  }
}

function describeEntry(path, rel, stats) {
  if (stats.isSymbolicLink()) {
    return { rel, type: 'symlink', target: readlinkSync(path), mtimeMs: stats.mtimeMs }
  }
  if (stats.isDirectory()) {
    return { rel, type: 'dir', mtimeMs: stats.mtimeMs }
  }
  if (stats.isFile()) {
    return { rel, type: 'file', size: stats.size, mtimeMs: stats.mtimeMs }
  }
  return { rel, type: 'other', mtimeMs: stats.mtimeMs }
}

function fingerprintBotsRoot(root) {
  const rootStats = tryLstat(root)
  if (!rootStats) {
    return { path: root, kind: 'bots-whitelist', exists: false, entries: [], total: 0 }
  }
  const entries = []
  let total = 0
  const hashedFiles = []
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    return {
      path: root,
      kind: 'bots-whitelist',
      exists: true,
      entries: [describeEntry(root, '', rootStats)],
      total: 0
    }
  }
  entries.push({ rel: '', type: 'dir', mtimeMs: rootStats.mtimeMs })
  const fingerprintWhitelistedFile = (path, rel, stats) => {
    const bytes = readFileSync(path)
    total += bytes.length
    hashedFiles.push(rel)
    return {
      rel,
      type: 'file',
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      sha256: sha256(bytes)
    }
  }
  const visitMemory = (dir, rel) => {
    const before = readdirSync(dir).sort()
    for (const name of before) {
      const path = join(dir, name)
      const childRel = `${rel}/${name}`
      const stats = lstatSync(path)
      if (stats.isSymbolicLink()) {
        entries.push(describeEntry(path, childRel, stats))
      } else if (stats.isDirectory()) {
        entries.push(describeEntry(path, childRel, stats))
        if (!name.startsWith('.')) {
          visitMemory(path, childRel)
        }
      } else if (
        stats.isFile() &&
        !name.startsWith('.') &&
        /\.md$/i.test(name)
      ) {
        entries.push(fingerprintWhitelistedFile(path, childRel, stats))
      } else {
        entries.push(describeEntry(path, childRel, stats))
      }
    }
  }
  for (const botName of readdirSync(root).sort()) {
    const botPath = join(root, botName)
    const botStats = lstatSync(botPath)
    if (!botStats.isDirectory() || botStats.isSymbolicLink()) {
      entries.push(describeEntry(botPath, botName, botStats))
      continue
    }
    entries.push(describeEntry(botPath, botName, botStats))
    for (const childName of readdirSync(botPath).sort()) {
      const childPath = join(botPath, childName)
      const childRel = `${botName}/${childName}`
      const childStats = lstatSync(childPath)
      if (childStats.isSymbolicLink()) {
        entries.push(describeEntry(childPath, childRel, childStats))
      } else if (childStats.isDirectory()) {
        entries.push(describeEntry(childPath, childRel, childStats))
        if (childName === 'memory') {
          visitMemory(childPath, childRel)
        }
      } else if (
        childStats.isFile() &&
        (childName === 'SOUL.md' || childName === 'MEMORY.md')
      ) {
        entries.push(fingerprintWhitelistedFile(childPath, childRel, childStats))
      } else {
        entries.push(describeEntry(childPath, childRel, childStats))
      }
    }
  }
  return {
    path: root,
    kind: 'bots-whitelist',
    exists: true,
    entries,
    total,
    hashedFiles
  }
}

function readActiveProfileIdForFingerprint(sourceRoot) {
  const indexPath = join(sourceRoot, 'orca-profile-index.json')
  try {
    const stats = lstatSync(indexPath)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return null
    }
    const index = JSON.parse(readFileSync(indexPath, 'utf8'))
    if (
      isObject(index) &&
      index.schemaVersion === 1 &&
      typeof index.activeProfileId === 'string' &&
      PROFILE_ID_PATTERN.test(index.activeProfileId)
    ) {
      return index.activeProfileId
    }
  } catch {
    // The import validates the index; an invalid index is fingerprinted as a file.
  }
  return null
}

function fingerprintSource(sourceRoot, sourceHome, extraRoots = []) {
  const files = [
    fingerprintFile(join(sourceRoot, 'orca-data.json'), 'legacy-data'),
    fingerprintFile(join(sourceRoot, 'orca-profile-index.json'), 'profile-index')
  ]
  const activeProfileId = readActiveProfileIdForFingerprint(sourceRoot)
  if (activeProfileId) {
    const profileDir = join(sourceRoot, 'profiles', activeProfileId)
    const databasePath = join(profileDir, 'profile-state.db')
    for (const suffix of ['', '.authority', '-wal', '-journal']) {
      files.push(
        fingerprintFile(
          `${databasePath}${suffix}`,
          suffix ? `profile-state${suffix}` : 'profile-state'
        )
      )
    }
  }
  const indicators = {}
  try {
    for (const name of readdirSync(sourceRoot)) {
      if (
        name === 'profiles' ||
        name.startsWith('orca-data.json.sqlite-export.') ||
        /^profile-state\.db(?:-wal|-shm|-journal)?(?:\.authority)?$/.test(name)
      ) {
        indicators[name] = describeEntry(
          join(sourceRoot, name),
          name,
          lstatSync(join(sourceRoot, name))
        )
      }
    }
  } catch {
    // Missing sourceRoot is represented by absent roots.
  }
  return {
    files,
    indicators,
    bots: [
      fingerprintBotsRoot(join(sourceHome, '.orca', 'bots')),
      fingerprintBotsRoot(join(sourceRoot, 'bots'))
    ],
    extra: extraRoots
      .filter((root) => existsSync(root))
      .sort()
      .map((root) => fingerprintTree(root))
  }
}

function sameFingerprint(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function assertSourceUnchanged(before, sourceRoot, sourceHome, extraRoots) {
  const after = fingerprintSource(sourceRoot, sourceHome, extraRoots)
  if (!sameFingerprint(before, after)) {
    throw new Error('Stable source data changed while reading it; import aborted without touching stable data')
  }
}

function isSafeInteger(value, minimum = 0) {
  return Number.isSafeInteger(value) && value >= minimum
}

function validateSqliteSchema(db) {
  const versionRow = db.prepare('PRAGMA user_version').get()
  const userVersion = versionRow ? Object.values(versionRow)[0] : undefined
  if (userVersion !== PROFILE_STATE_SCHEMA_VERSION) {
    throw new Error(`Expected profile-state SQLite user_version ${PROFILE_STATE_SCHEMA_VERSION}, got ${String(userVersion)}`)
  }
  const checks = db.prepare('PRAGMA quick_check').all()
  if (checks.length !== 1 || Object.values(checks[0] || {})[0] !== 'ok') {
    throw new Error('Profile-state SQLite quick_check failed')
  }
  for (const [table, requiredColumns] of Object.entries(REQUIRED_TABLES)) {
    const columns = new Set(
      db.prepare(`PRAGMA table_info('${table}')`).all().map((row) => row.name)
    )
    if (columns.size === 0) {
      throw new Error(`Profile-state SQLite is missing table: ${table}`)
    }
    for (const column of requiredColumns) {
      if (!columns.has(column)) {
        throw new Error(`Profile-state SQLite table ${table} is missing column ${column}`)
      }
    }
  }
}

function readProfileStateDocuments(db, expectedProfileId) {
  const metaRows = db.prepare('SELECT key, value FROM profile_state_meta').all()
  const meta = new Map()
  for (const row of metaRows) {
    if (meta.has(row.key)) {
      throw new Error(`Duplicate profile_state_meta key: ${row.key}`)
    }
    meta.set(row.key, row.value)
  }
  const profileId = meta.get('profile_id')
  if (typeof profileId !== 'string' || profileId !== expectedProfileId) {
    throw new Error(
      `Profile-state SQLite profile_id does not match active profile (${String(profileId)} != ${expectedProfileId})`
    )
  }
  const revisionText = meta.get('revision')
  const profileRevision = typeof revisionText === 'string' && /^\d+$/.test(revisionText)
    ? Number(revisionText)
    : NaN
  if (!isSafeInteger(profileRevision, 1)) {
    throw new Error(`Profile-state SQLite revision is invalid: ${String(revisionText)}`)
  }
  const automationRows = db
    .prepare(
      'SELECT domain, presence, domain_version, revision, updated_at, content_hash ' +
        'FROM profile_state_automation_runs_meta'
    )
    .all()
    .filter((row) => row.domain === 'automationRuns')
  if (automationRows.length !== 1) {
    throw new Error('Profile-state SQLite automation runs metadata row is missing or duplicated')
  }
  const automation = automationRows[0]
  const validPresences = new Set(['absent', 'null', 'array', 'document'])
  if (
    !validPresences.has(automation.presence) ||
    typeof automation.domain_version !== 'number' ||
    typeof automation.revision !== 'number' ||
    typeof automation.updated_at !== 'number' ||
    typeof automation.content_hash !== 'string' ||
    !Number.isSafeInteger(automation.domain_version) ||
    automation.domain_version < 1 ||
    !Number.isSafeInteger(automation.revision) ||
    !Number.isSafeInteger(automation.updated_at) ||
    automation.updated_at < 0 ||
    automation.revision > profileRevision
  ) {
    throw new Error('Profile-state SQLite automation runs metadata is invalid')
  }
  if (automation.presence === 'document') {
    if (
      automation.domain_version !== 1 ||
      automation.revision !== 0 ||
      automation.updated_at !== 0 ||
      automation.content_hash !== ''
    ) {
      throw new Error('Profile-state SQLite automation runs document metadata is invalid')
    }
  } else if (automation.presence === 'absent') {
    if (automation.revision < 1 || automation.content_hash !== '') {
      throw new Error('Profile-state SQLite automation runs absent metadata is invalid')
    }
  } else if (
    automation.revision < 1 ||
    !/^[a-f0-9]{64}$/.test(automation.content_hash)
  ) {
    throw new Error(`Profile-state SQLite automation runs ${automation.presence} metadata is invalid`)
  }
  const rows = db
    .prepare(
      'SELECT domain, payload, domain_version, revision, updated_at, content_hash ' +
        'FROM profile_state_documents'
    )
    .all()
  const documents = new Map()
  for (const row of rows) {
    if (typeof row.domain !== 'string' || !row.domain || documents.has(row.domain)) {
      throw new Error(`Invalid or duplicate profile-state document domain: ${String(row.domain)}`)
    }
    if (!isSafeInteger(row.domain_version, 1)) {
      throw new Error(`Invalid domain_version for ${row.domain}`)
    }
    if (!isSafeInteger(row.revision, 1) || row.revision > profileRevision) {
      throw new Error(`Invalid revision for ${row.domain}`)
    }
    if (!isSafeInteger(row.updated_at, 0)) {
      throw new Error(`Invalid updated_at for ${row.domain}`)
    }
    if (typeof row.payload !== 'string' || typeof row.content_hash !== 'string') {
      throw new Error(`Invalid payload fields for ${row.domain}`)
    }
    if (sha256(Buffer.from(row.payload, 'utf8')) !== row.content_hash.toLowerCase()) {
      throw new Error(`Profile-state document hash mismatch for ${row.domain}`)
    }
    let payload
    try {
      payload = JSON.parse(row.payload)
    } catch {
      throw new Error(`Profile-state document payload is not valid JSON for ${row.domain}`)
    }
    documents.set(row.domain, payload)
  }
  return documents
}

function hasSqliteIndicators(sourceRoot) {
  const direct = [
    join(sourceRoot, 'orca-profile-index.json'),
    join(sourceRoot, 'orca-profile-index.json.authority'),
    join(sourceRoot, 'profiles'),
    join(sourceRoot, 'profile-state.db'),
    join(sourceRoot, 'profile-state.db.authority')
  ]
  if (direct.some((path) => existsSync(path))) {
    return true
  }
  try {
    return readdirSync(sourceRoot).some(
      (name) =>
        name.startsWith('orca-data.json.sqlite-export.') ||
        /^profile-state\.db(?:-wal|-shm|-journal)?$/.test(name)
    )
  } catch {
    return false
  }
}

function readSourceIndexAndSnapshot(sourceRoot, snapshotDir, sourceHome) {
  const indexPath = join(sourceRoot, 'orca-profile-index.json')
  assertRegular(indexPath, 'Stable profile index')
  let index
  try {
    index = JSON.parse(readFileSync(indexPath, 'utf8'))
  } catch {
    throw new Error('Stable profile index is not valid JSON')
  }
  if (
    !isObject(index) ||
    index.schemaVersion !== 1 ||
    typeof index.activeProfileId !== 'string' ||
    !PROFILE_ID_PATTERN.test(index.activeProfileId) ||
    !Array.isArray(index.profiles) ||
    !index.profiles.some((profile) => isObject(profile) && profile.id === index.activeProfileId)
  ) {
    throw new Error('Stable profile index is invalid; refusing SQLite import')
  }
  const profileDir = join(sourceRoot, 'profiles', index.activeProfileId)
  const databasePath = join(profileDir, 'profile-state.db')
  if (!existsSync(databasePath)) {
    throw new Error(
      `Stable active profile database is missing (${index.activeProfileId}); refusing legacy fallback`
    )
  }
  assertRegular(databasePath, 'Stable profile-state database')
  const authorityPath = `${databasePath}.authority`
  if (!existsSync(authorityPath)) {
    throw new Error('Stable profile-state authority marker is missing')
  }
  assertRegular(authorityPath, 'Stable profile-state authority marker')
  if (readFileSync(authorityPath, 'utf8') !== 'sqlite\n') {
    throw new Error('Stable profile-state authority marker is invalid')
  }
  for (const suffix of ['', '-wal', '-journal']) {
    const sourcePath = `${databasePath}${suffix}`
    if (!tryLstat(sourcePath)) {
      continue
    }
    assertRegular(sourcePath, `Stable SQLite file ${basename(sourcePath)}`)
    writeFileSync(join(snapshotDir, `profile-state.db${suffix}`), readFileSync(sourcePath), {
      flag: 'wx'
    })
  }
  return { activeProfileId: index.activeProfileId, snapshotDb: join(snapshotDir, 'profile-state.db') }
}

function chooseSourceBotsRoot(sourceRoot, sourceHome, projectGroups) {
  const candidates = [
    join(sourceHome, '.orca', 'bots'),
    join(sourceRoot, 'bots')
  ]
  if (Array.isArray(projectGroups)) {
    for (const group of projectGroups) {
      if (
        isObject(group) &&
        group.connectionId === null &&
        group.parentGroupId === null &&
        typeof group.parentPath === 'string' &&
        candidates.some((candidate) => samePath(candidate, group.parentPath))
      ) {
        return candidates.find((candidate) => samePath(candidate, group.parentPath))
      }
    }
  }
  return candidates.find((candidate) => existsSync(candidate)) || candidates[0]
}

function sanitizeBot(rawBot) {
  if (!isObject(rawBot)) {
    return null
  }
  const id = typeof rawBot.id === 'string' ? rawBot.id.trim() : ''
  const name = typeof rawBot.name === 'string' ? rawBot.name.trim() : ''
  const folder = typeof rawBot.folder === 'string' ? rawBot.folder : ''
  const folderWorkspaceId =
    typeof rawBot.folderWorkspaceId === 'string' ? rawBot.folderWorkspaceId : ''
  const notifications = isObject(rawBot.notifications) ? rawBot.notifications : {}
  if (
    !ID_PATTERN.test(id) ||
    !name ||
    name.length > 64 ||
    /[\u0000-\u001f\u007f]/.test(name) ||
    rawBot.hostId !== 'local' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(folder) ||
    !folderWorkspaceId ||
    !BOT_AGENTS.has(rawBot.agent) ||
    typeof rawBot.createdAt !== 'number' ||
    typeof rawBot.updatedAt !== 'number'
  ) {
    return null
  }
  const bot = {
    id,
    name,
    hostId: 'local',
    folder,
    folderWorkspaceId,
    agent: rawBot.agent,
    avatar: null,
    paused: typeof rawBot.paused === 'boolean' ? rawBot.paused : false,
    notifications: {
      needsPermission:
        typeof notifications.needsPermission === 'boolean' ? notifications.needsPermission : true,
      taskComplete:
        typeof notifications.taskComplete === 'boolean' ? notifications.taskComplete : true,
      couldNotFinish:
        typeof notifications.couldNotFinish === 'boolean' ? notifications.couldNotFinish : true
    },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: rawBot.createdAt,
    updatedAt: rawBot.updatedAt
  }
  if (isSafeInteger(rawBot.sidebarOrder, 0)) {
    bot.sidebarOrder = rawBot.sidebarOrder
  }
  return bot
}

function buildImportedState(documents, options) {
  const now = options.now
  const sourceBots = []
  for (const domain of ['bots', 'botsNewerAgents']) {
    if (documents.has(domain)) {
      if (!Array.isArray(documents.get(domain))) {
        throw new Error(`Stable domain ${domain} must be an array`)
      }
      sourceBots.push(...documents.get(domain))
    }
  }
  const folderWorkspaces = documents.has('folderWorkspaces')
    ? documents.get('folderWorkspaces')
    : []
  if (!Array.isArray(folderWorkspaces)) {
    throw new Error('Stable domain folderWorkspaces must be an array')
  }
  const projectGroups = documents.has('projectGroups') ? documents.get('projectGroups') : []
  if (!Array.isArray(projectGroups)) {
    throw new Error('Stable domain projectGroups must be an array')
  }
  const sourceBotsRoot = chooseSourceBotsRoot(options.sourceRoot, options.sourceHome, projectGroups)
  const targetBotsRoot = join(options.targetRoot, 'bots')
  const workspaceById = new Map()
  for (const workspace of folderWorkspaces) {
    if (
      isObject(workspace) &&
      typeof workspace.id === 'string' &&
      ID_PATTERN.test(workspace.id) &&
      !workspaceById.has(workspace.id)
    ) {
      workspaceById.set(workspace.id, workspace)
    }
  }
  const importedBots = []
  const importedWorkspaces = []
  const seenBotIds = new Set()
  const seenWorkspaceIds = new Set()
  for (const rawBot of sourceBots) {
    const bot = sanitizeBot(rawBot)
    if (!bot || seenBotIds.has(bot.id)) {
      continue
    }
    const workspace = workspaceById.get(bot.folderWorkspaceId)
    if (
      !workspace ||
      workspace.connectionId !== null ||
      typeof workspace.name !== 'string' ||
      !workspace.name.trim() ||
      typeof workspace.folderPath !== 'string' ||
      !isAbsolute(workspace.folderPath) ||
      !samePath(workspace.folderPath, join(sourceBotsRoot, bot.folder)) ||
      seenWorkspaceIds.has(workspace.id)
    ) {
      continue
    }
    const sourceBotDir = join(sourceBotsRoot, bot.folder)
    if (!isInside(sourceBotsRoot, sourceBotDir) || !existsSync(sourceBotDir)) {
      continue
    }
    if (lstatSync(sourceBotDir).isSymbolicLink() || !lstatSync(sourceBotDir).isDirectory()) {
      throw new Error(`Bot directory must not be a symlink or non-directory: ${bot.folder}`)
    }
    const sortOrder = isSafeInteger(workspace.sortOrder, 0) ? workspace.sortOrder : importedWorkspaces.length
    const createdAt = typeof workspace.createdAt === 'number' ? workspace.createdAt : now
    const updatedAt = typeof workspace.updatedAt === 'number' ? workspace.updatedAt : now
    const lastActivityAt =
      typeof workspace.lastActivityAt === 'number' ? workspace.lastActivityAt : updatedAt
    importedBots.push(bot)
    importedWorkspaces.push({
      id: workspace.id,
      projectGroupId: typeof workspace.projectGroupId === 'string' ? workspace.projectGroupId : 'bots',
      name: workspace.name.trim(),
      folderPath: join(targetBotsRoot, bot.folder),
      connectionId: null,
      linkedTask: null,
      linkedTaskSourceContext: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder,
      lastActivityAt,
      createdAt,
      updatedAt
    })
    seenBotIds.add(bot.id)
    seenWorkspaceIds.add(workspace.id)
  }
  if (importedBots.length === 0) {
    return { importedBots: [], importedWorkspaces: [], importedGroups: [], ui: null, layout: null, mirror: null, sourceBotsRoot }
  }
  const allowedBotIds = importedBots.map((bot) => bot.id)
  const sourceHiddenGroup = projectGroups.find(
    (group) =>
      isObject(group) &&
      group.connectionId === null &&
      (group.parentGroupId === null || group.parentGroupId === undefined) &&
      typeof group.parentPath === 'string' &&
      samePath(group.parentPath, sourceBotsRoot)
  )
  const allowedOrigins = new Set(['manual', 'folder-scan', 'migration', 'thread-home'])
  const groupId =
    sourceHiddenGroup && typeof sourceHiddenGroup.id === 'string' && ID_PATTERN.test(sourceHiddenGroup.id)
      ? sourceHiddenGroup.id
      : 'bots'
  const importedGroup = {
    id: groupId,
    name:
      sourceHiddenGroup && typeof sourceHiddenGroup.name === 'string' && sourceHiddenGroup.name.trim()
        ? sourceHiddenGroup.name.trim()
        : 'Bots',
    parentPath: targetBotsRoot,
    connectionId: null,
    parentGroupId: null,
    createdFrom:
      sourceHiddenGroup && allowedOrigins.has(sourceHiddenGroup.createdFrom)
        ? sourceHiddenGroup.createdFrom
        : 'manual',
    tabOrder:
      sourceHiddenGroup && isSafeInteger(sourceHiddenGroup.tabOrder, 0) ? sourceHiddenGroup.tabOrder : 0,
    isCollapsed: sourceHiddenGroup?.isCollapsed === true,
    color:
      sourceHiddenGroup && typeof sourceHiddenGroup.color === 'string'
        ? sourceHiddenGroup.color
        : null,
    createdAt:
      sourceHiddenGroup && typeof sourceHiddenGroup.createdAt === 'number'
        ? sourceHiddenGroup.createdAt
        : now,
    updatedAt:
      sourceHiddenGroup && typeof sourceHiddenGroup.updatedAt === 'number'
        ? sourceHiddenGroup.updatedAt
        : now
  }
  for (const workspace of importedWorkspaces) {
    workspace.projectGroupId = importedGroup.id
  }
  const sourceUi = isObject(documents.get('ui')) ? documents.get('ui') : {}
  const mirror = isObject(sourceUi.botSidebarFolders) ? sourceUi.botSidebarFolders : { folders: [] }
  const layout = canonicalLayoutFromMirror(mirror, allowedBotIds)
  const layoutHasContent = layout.folders.length > 0 || layout.loose.length > 0
  const parentByFolder = new Map()
  for (const folder of layout.folders) {
    for (const key of folder.keys) {
      const childId = folderKeyId(key)
      if (childId !== undefined) {
        parentByFolder.set(childId, folder.id)
      }
    }
  }
  const view = isObject(sourceUi.botSidebarView) ? sourceUi.botSidebarView : {}
  const validSort = ['manual', 'smart', 'recent', 'name'].includes(view.sortBy)
    ? view.sortBy
    : 'manual'
  const targetUi = {
    botSidebarView: {
      sortBy: layoutHasContent ? 'manual' : validSort,
      hidePausedBots: false,
      hideSleepingBots: false,
      hideSharedBots: false,
      hidePoppedOutBots: false,
      hideSleepingWorkers: false
    },
    botSidebarFolders: {
      folders: layout.folders.map((folder) => ({
        id: folder.id,
        name: folder.name,
        icon: folder.icon,
        ...(folder.color ? { color: folder.color } : {}),
        folded: folder.folded,
        keys: [...folder.keys],
        ...(parentByFolder.has(folder.id) ? { parentId: parentByFolder.get(folder.id) } : {})
      }))
    }
  }
  const rawOrder = Array.isArray(documents.get('botOrder')) ? documents.get('botOrder') : []
  const botOrder = []
  for (const id of rawOrder) {
    if (typeof id === 'string' && seenBotIds.has(id) && !botOrder.includes(id)) {
      botOrder.push(id)
    }
  }
  return {
    importedBots,
    importedWorkspaces,
    importedGroups: [importedGroup],
    ui: targetUi,
    layout: layoutHasContent ? layout : null,
    mirror: targetUi.botSidebarFolders,
    botOrder,
    sourceBotsRoot
  }
}

function copyWhitelistedBotFiles(sourceBotsRoot, targetBotsRoot, bots) {
  let fileCount = 0
  let totalBytes = 0
  const importedFiles = []
  const copyFile = (sourcePath, relativePath) => {
    const stats = assertRegular(sourcePath, `Bot file ${relativePath}`)
    if (stats.size > MAX_BOT_FILE_BYTES) {
      throw new Error(`Bot file exceeds ${MAX_BOT_FILE_BYTES} bytes: ${relativePath}`)
    }
    if (fileCount + 1 > MAX_BOT_FILES || totalBytes + stats.size > MAX_BOT_TOTAL_BYTES) {
      throw new Error('Imported bot files exceed whitelist count or byte limits')
    }
    const destination = join(targetBotsRoot, relativePath)
    if (!isInside(targetBotsRoot, destination)) {
      throw new Error(`Refusing bot file path escape: ${relativePath}`)
    }
    mkdirSync(dirname(destination), { recursive: true })
    const bytes = readFileSync(sourcePath)
    writeFileSync(destination, bytes, { flag: 'wx' })
    fileCount += 1
    totalBytes += bytes.length
    importedFiles.push(relativePath.replace(/\\/g, '/'))
  }
  for (const bot of bots) {
    const sourceDir = join(sourceBotsRoot, bot.folder)
    const targetBase = bot.folder
    for (const name of ['SOUL.md', 'MEMORY.md']) {
      const sourcePath = join(sourceDir, name)
      if (existsSync(sourcePath)) {
        copyFile(sourcePath, join(targetBase, name))
      }
    }
    const memoryDir = join(sourceDir, 'memory')
    if (!existsSync(memoryDir)) {
      continue
    }
    if (lstatSync(memoryDir).isSymbolicLink() || !lstatSync(memoryDir).isDirectory()) {
      throw new Error(`Bot memory path must be a regular directory: ${bot.folder}/memory`)
    }
    const visitMemory = (current, relativeParts) => {
      for (const name of readdirSync(current).sort()) {
        if (!name || name === '..' || /[\u0000-\u001f]/.test(name)) {
          throw new Error(`Unsafe entry in bot memory: ${bot.folder}/memory`)
        }
        const sourcePath = join(current, name)
        const stats = lstatSync(sourcePath)
        if (stats.isSymbolicLink()) {
          throw new Error(`Symlink rejected in bot memory: ${bot.folder}/memory/${relativeParts.concat(name).join('/')}`)
        }
        if (name.startsWith('.')) {
          continue
        }
        if (stats.isDirectory()) {
          visitMemory(sourcePath, relativeParts.concat(name))
        } else if (stats.isFile() && /\.md$/i.test(name)) {
          copyFile(
            sourcePath,
            join(targetBase, 'memory', ...relativeParts, name)
          )
        }
      }
    }
    visitMemory(memoryDir, [])
  }
  return { fileCount, totalBytes, importedFiles }
}

function createTargetDatabase(dbPath, docs, now) {
  const { DatabaseSync } = require('node:sqlite')
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      CREATE TABLE profile_state_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );
      CREATE TABLE profile_state_documents (
        domain TEXT PRIMARY KEY NOT NULL,
        payload TEXT NOT NULL,
        domain_version INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        content_hash TEXT NOT NULL
      );
      CREATE TABLE profile_state_automation_runs_meta (
        domain TEXT PRIMARY KEY NOT NULL,
        presence TEXT NOT NULL,
        domain_version INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        content_hash TEXT NOT NULL
      );
      CREATE TABLE profile_state_automation_runs (
        run_id TEXT PRIMARY KEY NOT NULL,
        ordinal INTEGER NOT NULL,
        payload TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      PRAGMA user_version = ${PROFILE_STATE_SCHEMA_VERSION};
    `)
    db.exec('BEGIN IMMEDIATE')
    try {
      const insertMeta = db.prepare('INSERT INTO profile_state_meta (key, value) VALUES (?, ?)')
      insertMeta.run('profile_id', 'local-default')
      insertMeta.run('revision', '1')
      db.prepare(
        'INSERT INTO profile_state_automation_runs_meta ' +
          '(domain, presence, domain_version, revision, updated_at, content_hash) ' +
          "VALUES ('automationRuns', 'document', 1, 0, 0, '')"
      ).run()
      const insertDoc = db.prepare(
        'INSERT INTO profile_state_documents ' +
          '(domain, payload, domain_version, revision, updated_at, content_hash) VALUES (?, ?, 1, 1, ?, ?)'
      )
      for (const [domain, payload] of Object.entries(docs)) {
        const serialized = JSON.stringify(payload)
        insertDoc.run(domain, serialized, now, sha256(Buffer.from(serialized, 'utf8')))
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
}

function verifyTargetDatabase(dbPath) {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    validateSqliteSchema(db)
    const docs = readProfileStateDocuments(db, 'local-default')
    const allowedDomains = new Set([
      'bots',
      'folderWorkspaces',
      'projectGroups',
      'ui',
      'botOrder'
    ])
    for (const domain of docs.keys()) {
      if (!allowedDomains.has(domain)) {
        throw new Error(`Staged profile-state database has unexpected domain: ${domain}`)
      }
    }
    if (!Array.isArray(docs.get('bots')) || !isObject(docs.get('ui'))) {
      throw new Error('Staged profile-state database failed whitelist verification')
    }
  } finally {
    db.close()
  }
}

function writeProfileIndex(profileRoot, now) {
  const profile = {
    id: 'local-default',
    name: 'Personal',
    kind: 'local',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    avatar: { kind: 'initials', initials: 'P', color: 'neutral' }
  }
  writeFileSync(
    join(profileRoot, 'orca-profile-index.json'),
    `${JSON.stringify({ schemaVersion: 1, activeProfileId: 'local-default', profiles: [profile] }, null, 2)}\n`,
    { encoding: 'utf8', flag: 'wx' }
  )
}

function readLegacyDocuments(sourceRoot) {
  const legacyPath = join(sourceRoot, 'orca-data.json')
  assertRegular(legacyPath, 'Legacy orca-data.json')
  let data
  try {
    data = JSON.parse(readFileSync(legacyPath, 'utf8'))
  } catch {
    throw new Error('Legacy orca-data.json is not valid JSON')
  }
  if (!isObject(data)) {
    throw new Error('Legacy orca-data.json must be an object')
  }
  const docs = new Map()
  for (const domain of ['bots', 'folderWorkspaces', 'projectGroups', 'ui', 'botOrder']) {
    if (data[domain] !== undefined) {
      docs.set(domain, data[domain])
    }
  }
  return docs
}

function importStableBots({
  sourceRoot,
  targetRoot,
  sourceHome,
  home,
  legacy = false,
  now = Date.now()
}) {
  if (!sourceRoot || !targetRoot || !sourceHome || !isAbsolute(sourceRoot) || !isAbsolute(targetRoot)) {
    throw new Error('Import requires absolute sourceRoot, targetRoot, and sourceHome')
  }
  if (existsSync(targetRoot)) {
    return { status: 'existing', importedBots: 0, importedFiles: 0 }
  }
  if (!existsSync(sourceRoot)) {
    return { status: 'no-source', importedBots: 0, importedFiles: 0 }
  }
  if (samePath(sourceRoot, targetRoot) || isInside(sourceRoot, targetRoot) || isInside(targetRoot, sourceRoot)) {
    throw new Error('Preview target and stable source must be independent directories')
  }
  const sqlitePresent = hasSqliteIndicators(sourceRoot)
  if (sqlitePresent && legacy) {
    throw new Error('SQLite-backed stable data cannot be downgraded to legacy import')
  }
  if (!sqlitePresent && !existsSync(join(sourceRoot, 'orca-data.json'))) {
    return { status: 'no-source', importedBots: 0, importedFiles: 0 }
  }
  if (!sqlitePresent && !legacy) {
    throw new Error('Legacy stable data requires explicit --legacy opt-in')
  }
  mkdirSync(dirname(targetRoot), { recursive: true })
  const stagingRoot = mkdtempSync(join(dirname(targetRoot), '.nested-preview-import-'))
  let renamed = false
  try {
    const preFingerprint = fingerprintSource(sourceRoot, sourceHome)
    const snapshotDir = join(stagingRoot, '.snapshot')
    mkdirSync(snapshotDir)
    let documents
    if (sqlitePresent) {
      const { activeProfileId, snapshotDb } = readSourceIndexAndSnapshot(
        sourceRoot,
        snapshotDir,
        sourceHome
      )
      const { DatabaseSync } = require('node:sqlite')
      const snapshotDbHandle = new DatabaseSync(snapshotDb)
      try {
        validateSqliteSchema(snapshotDbHandle)
        documents = readProfileStateDocuments(snapshotDbHandle, activeProfileId)
      } finally {
        snapshotDbHandle.close()
      }
    } else {
      documents = readLegacyDocuments(sourceRoot)
    }
    rmSync(snapshotDir, { recursive: true, force: true })
    const state = buildImportedState(documents, {
      now,
      sourceRoot,
      sourceHome,
      targetRoot
    })
    if (state.importedBots.length === 0) {
      assertSourceUnchanged(preFingerprint, sourceRoot, sourceHome)
      rmSync(stagingRoot, { recursive: true, force: true })
      return { status: 'no-bots', importedBots: 0, importedFiles: 0 }
    }
    const targetBotsRoot = join(stagingRoot, 'bots')
    const copied = copyWhitelistedBotFiles(state.sourceBotsRoot, targetBotsRoot, state.importedBots)
    assertSourceUnchanged(preFingerprint, sourceRoot, sourceHome)
    writeProfileIndex(stagingRoot, now)
    const targetDbPath = join(stagingRoot, 'profiles', 'local-default', 'profile-state.db')
    const targetDocuments = {
      bots: state.importedBots,
      folderWorkspaces: state.importedWorkspaces,
      projectGroups: state.importedGroups,
      ui: state.ui,
      ...(state.botOrder.length > 0 ? { botOrder: state.botOrder } : {})
    }
    createTargetDatabase(targetDbPath, targetDocuments, now)
    writeFileSync(`${targetDbPath}.authority`, 'sqlite\n', { encoding: 'utf8', flag: 'wx' })
    for (const suffix of ['-wal', '-shm', '-journal']) {
      if (existsSync(`${targetDbPath}${suffix}`)) {
        throw new Error(`Staged profile-state database left an unexpected ${suffix} sidecar`)
      }
    }
    verifyTargetDatabase(targetDbPath)
    let seedWritten = false
    let seedHash = null
    if (state.layout) {
      const seed = writeSeedFile(stagingRoot, JSON.stringify(state.layout))
      seedWritten = true
      seedHash = seed.seedHash
    }
    if (existsSync(targetRoot)) {
      rmSync(stagingRoot, { recursive: true, force: true })
      return { status: 'existing', importedBots: 0, importedFiles: 0 }
    }
    try {
      renameSync(stagingRoot, targetRoot)
      renamed = true
    } catch (error) {
      if (existsSync(targetRoot)) {
        rmSync(stagingRoot, { recursive: true, force: true })
        return { status: 'existing', importedBots: 0, importedFiles: 0 }
      }
      throw error
    }
    return {
      status: 'imported',
      importedBots: state.importedBots.length,
      importedFiles: copied.fileCount,
      importedBytes: copied.totalBytes,
      seedWritten,
      seedHash,
      profileId: 'local-default',
      sourceKind: sqlitePresent ? 'sqlite-v3' : 'legacy-json'
    }
  } catch (error) {
    if (!renamed) {
      rmSync(stagingRoot, { recursive: true, force: true })
    }
    throw error
  } finally {
    rmSync(join(stagingRoot, '.snapshot'), { recursive: true, force: true })
  }
}

function parseCliArgs(argv) {
  const options = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--legacy') {
      options.legacy = true
    } else if (arg === '--json') {
      options.json = true
    } else if (arg === '--source' || arg === '--target' || arg === '--source-home') {
      const value = argv[index + 1]
      if (!value) {
        throw new Error(`Missing value for ${arg}`)
      }
      index += 1
      options[arg === '--source' ? 'sourceRoot' : arg === '--target' ? 'targetRoot' : 'sourceHome'] = value
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!options.sourceRoot || !options.targetRoot || !options.sourceHome) {
    throw new Error('Usage: preview-import.cjs --source <stable root> --target <preview profile> --source-home <home> [--legacy] [--json]')
  }
  return options
}

if (require.main === module) {
  try {
    const options = parseCliArgs(process.argv.slice(2))
    const result = importStableBots(options)
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } catch (error) {
    process.stderr.write(`[preview-import] ${error.message}\n`)
    process.exitCode = 1
  }
}

module.exports = {
  BOT_AGENTS,
  sanitizeBot,
  buildImportedState,
  copyWhitelistedBotFiles,
  importStableBots,
  fingerprintSource,
  fingerprintBotsRoot,
  validateSqliteSchema,
  readProfileStateDocuments,
  readSourceIndexAndSnapshot,
  parseCliArgs
}
