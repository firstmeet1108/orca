'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, relative } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const importer = require('./preview-import.cjs')
const seedModule = require('./preview-folder-seed.cjs')

const TEST_TMP = process.env.ORCA_PREVIEW_TEST_TEMP || join(tmpdir(), 'orca-preview-tooling-tests')

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function tempDir(t, prefix) {
  mkdirSync(TEST_TMP, { recursive: true })
  const dir = mkdtempSync(join(TEST_TMP, prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function snapshotTree(root) {
  const entries = []
  const visit = (current, rel) => {
    const stats = lstatSync(current)
    if (stats.isDirectory()) {
      entries.push({ rel, type: 'dir', mtimeMs: stats.mtimeMs })
      for (const name of readdirSync(current).sort()) {
        visit(join(current, name), rel ? `${rel}/${name}` : name)
      }
      return
    }
    if (stats.isFile()) {
      entries.push({
        rel,
        type: 'file',
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        sha256: sha256(readFileSync(current))
      })
    }
  }
  visit(root, '')
  return entries
}

function listRelativeFiles(root) {
  const files = []
  const visit = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stats = lstatSync(path)
      if (stats.isDirectory()) {
        visit(path)
      } else {
        files.push(relative(root, path).replace(/\\/g, '/'))
      }
    }
  }
  visit(root)
  return files
}

function createSchema(db) {
  db.exec(`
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
    PRAGMA user_version = 3;
  `)
}

function createV3Source(root, options = {}) {
  const stableRoot = join(root, 'orca')
  const sourceHome = join(root, 'home')
  const botsRoot = join(sourceHome, '.orca', 'bots')
  const profileDir = join(stableRoot, 'profiles', 'local-default')
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(botsRoot, { recursive: true })
  for (const bot of ['alpha-bot', 'beta-bot']) {
    const botDir = join(botsRoot, bot)
    mkdirSync(join(botDir, 'memory', 'nested'), { recursive: true })
    mkdirSync(join(botDir, 'memory', '.hidden'), { recursive: true })
    mkdirSync(join(botDir, 'work'), { recursive: true })
    mkdirSync(join(botDir, 'artifacts'), { recursive: true })
    writeFileSync(join(botDir, 'SOUL.md'), `# ${bot}\nSynthetic soul\n`)
    writeFileSync(join(botDir, 'MEMORY.md'), `# ${bot}\nSynthetic memory\n`)
    writeFileSync(join(botDir, 'memory', 'real.md'), `# ${bot}\nRemembered fact\n`)
    writeFileSync(join(botDir, 'memory', 'nested', 'deep.md'), 'Nested memory\n')
    writeFileSync(join(botDir, 'memory', '.DS_Store'), 'HIDDEN_DS_STORE_SENTINEL')
    writeFileSync(join(botDir, 'memory', 'note.txt'), 'TEXT_MEMORY_SENTINEL')
    writeFileSync(join(botDir, 'memory', '.hidden', 'secret.md'), 'HIDDEN_DIR_SENTINEL')
    writeFileSync(join(botDir, 'work', 'large.bin'), Buffer.alloc(256 * 1024, 3))
    writeFileSync(join(botDir, 'artifacts', 'artifact.bin'), Buffer.alloc(128 * 1024, 5))
  }
  writeFileSync(join(botsRoot, 'unrelated-top-level.bin'), Buffer.alloc(64 * 1024, 9))
  for (const [relativePath, content] of [
    ['account-session.json.enc', 'STABLE_ACCOUNT_SENTINEL'],
    ['remote-connections.json', 'STABLE_REMOTE_SENTINEL'],
    ['Local Storage/leveldb/000001.log', 'STABLE_CHROMIUM_SENTINEL'],
    ['Cookies', 'STABLE_COOKIE_SENTINEL']
  ]) {
    const path = join(stableRoot, ...relativePath.split('/'))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
  const index = {
    schemaVersion: 1,
    activeProfileId: 'local-default',
    profiles: [{ id: 'local-default', name: 'Personal', kind: 'local' }]
  }
  writeFileSync(join(stableRoot, 'orca-profile-index.json'), `${JSON.stringify(index, null, 2)}\n`)
  const databasePath = join(profileDir, 'profile-state.db')
  writeFileSync(`${databasePath}.authority`, 'sqlite\n')
  const db = new DatabaseSync(databasePath)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = 0;')
  createSchema(db)
  const docs = {
    bots: [
      {
        id: 'alpha-bot',
        name: 'Alpha Bot',
        hostId: 'local',
        folder: 'alpha-bot',
        folderWorkspaceId: 'workspace-alpha',
        agent: 'codex',
        avatar: 'https://example.invalid/avatar.png',
        members: [{ id: 'member-a' }, { id: 'member-b' }],
        slack: { channel: 'synthetic' },
        createdAt: 100,
        updatedAt: 100
      },
      {
        id: 'beta-bot',
        name: 'Beta Bot',
        hostId: 'local',
        folder: 'beta-bot',
        folderWorkspaceId: 'workspace-beta',
        agent: 'claude',
        avatar: null,
        paused: true,
        members: [],
        linear: { issue: 'SYN-1' },
        github: { repo: 'synthetic/repo' },
        chatSessionId: 'remote-chat',
        shares: [{ token: 'must-not-copy' }],
        secretToken: 'must-not-copy',
        createdAt: 200,
        updatedAt: 200
      },
      {
        id: 'remote-bot',
        name: 'Remote Bot',
        hostId: 'remote-host',
        folder: 'remote-bot',
        folderWorkspaceId: 'workspace-remote',
        agent: 'codex',
        createdAt: 300,
        updatedAt: 300
      }
    ],
    folderWorkspaces: [
      {
        id: 'workspace-alpha',
        name: 'Alpha Workspace',
        folderPath: join(botsRoot, 'alpha-bot'),
        connectionId: null,
        sortOrder: 0,
        createdAt: 100,
        updatedAt: 100
      },
      {
        id: 'workspace-beta',
        name: 'Beta Workspace',
        folderPath: join(botsRoot, 'beta-bot'),
        connectionId: null,
        sortOrder: 1,
        createdAt: 200,
        updatedAt: 200
      },
      {
        id: 'workspace-remote',
        name: 'Remote Workspace',
        folderPath: '/remote/only/remote-bot',
        connectionId: 'ssh-remote',
        sortOrder: 2,
        createdAt: 300,
        updatedAt: 300
      }
    ],
    projectGroups: [
      {
        id: 'bots-group',
        name: 'Bots',
        parentPath: botsRoot,
        connectionId: null,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    ui: {
      botSidebarView: { sortBy: 'manual' },
      botSidebarFolders: {
        loose: [],
        folders: [
          {
            id: 'qa-parent',
            name: 'Parent Folder',
            icon: 'Layers',
            folded: false,
            keys: ['folder:qa-child', 'local/alpha-bot']
          },
          {
            id: 'qa-child',
            name: 'Child Folder',
            icon: 'Book',
            folded: false,
            parentId: 'qa-parent',
            keys: ['local/beta-bot']
          },
          {
            id: 'qa-empty',
            name: 'Empty Folder',
            icon: 'Star',
            folded: false,
            keys: []
          }
        ]
      }
    },
    botOrder: ['beta-bot', 'alpha-bot', 'remote-bot']
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const insertMeta = db.prepare('INSERT INTO profile_state_meta (key, value) VALUES (?, ?)')
    insertMeta.run('profile_id', 'local-default')
    insertMeta.run('revision', '200000')
    const automation = options.automation || {
      domain: 'automationRuns',
      presence: 'array',
      domain_version: 1,
      revision: 150955,
      updated_at: 1797695982552,
      content_hash: 'a'.repeat(64)
    }
    db.prepare(
      'INSERT INTO profile_state_automation_runs_meta ' +
        '(domain, presence, domain_version, revision, updated_at, content_hash) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      automation.domain,
      automation.presence,
      automation.domain_version,
      automation.revision,
      automation.updated_at,
      automation.content_hash
    )
    db.prepare(
      'INSERT INTO profile_state_automation_runs ' +
        '(run_id, ordinal, payload, content_hash, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('run-sentinel', 0, '{"secret":"not-imported"}', 'b'.repeat(64), 150955, 1797695982552)
    const insertDoc = db.prepare(
      'INSERT INTO profile_state_documents ' +
        '(domain, payload, domain_version, revision, updated_at, content_hash) VALUES (?, ?, 1, 1, ?, ?)'
    )
    for (const [domain, payload] of Object.entries(docs)) {
      const serialized = JSON.stringify(payload)
      insertDoc.run(domain, serialized, 100, sha256(Buffer.from(serialized, 'utf8')))
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { stableRoot, sourceHome, botsRoot, databasePath, db }
}

test('v3 WAL import copies only whitelisted data, removes private snapshot, clears unsafe bot fields, and preserves source', (t) => {
  const root = tempDir(t, 'import-wal-')
  const source = createV3Source(root)
  const targetRoot = join(root, 'Orca Nested Folders Preview')
  const sourceBefore = {
    stable: snapshotTree(source.stableRoot),
    home: snapshotTree(source.sourceHome)
  }
  const dbBytes = readFileSync(source.databasePath)
  const walBytes = readFileSync(`${source.databasePath}-wal`)
  const shmBytes = readFileSync(`${source.databasePath}-shm`)
  const dbStat = lstatSync(source.databasePath)
  const walStat = lstatSync(`${source.databasePath}-wal`)
  const shmStat = lstatSync(`${source.databasePath}-shm`)
  try {
    const fingerprintBefore = importer.fingerprintSource(source.stableRoot, source.sourceHome)
    const result = importer.importStableBots({
      sourceRoot: source.stableRoot,
      targetRoot,
      sourceHome: source.sourceHome,
      now: 5000
    })
    assert.equal(result.status, 'imported')
    assert.equal(result.sourceKind, 'sqlite-v3')
    assert.equal(result.importedBots, 2)
    assert.equal(result.seedWritten, true)
    assert.ok(result.seedHash)

    assert.deepEqual(
      importer.fingerprintSource(source.stableRoot, source.sourceHome),
      fingerprintBefore,
      'source fingerprint changed during import'
    )
    assert.deepEqual(readFileSync(source.databasePath), dbBytes)
    assert.deepEqual(readFileSync(`${source.databasePath}-wal`), walBytes)
    assert.deepEqual(readFileSync(`${source.databasePath}-shm`), shmBytes)
    assert.equal(lstatSync(source.databasePath).mtimeMs, dbStat.mtimeMs)
    assert.equal(lstatSync(`${source.databasePath}-wal`).mtimeMs, walStat.mtimeMs)
    assert.equal(lstatSync(`${source.databasePath}-shm`).mtimeMs, shmStat.mtimeMs)
    assert.deepEqual(snapshotTree(source.stableRoot), sourceBefore.stable)
    assert.deepEqual(snapshotTree(source.sourceHome), sourceBefore.home)

    const files = listRelativeFiles(targetRoot)
    assert.deepEqual(files, [
      'bots/alpha-bot/MEMORY.md',
      'bots/alpha-bot/SOUL.md',
      'bots/alpha-bot/memory/nested/deep.md',
      'bots/alpha-bot/memory/real.md',
      'bots/beta-bot/MEMORY.md',
      'bots/beta-bot/SOUL.md',
      'bots/beta-bot/memory/nested/deep.md',
      'bots/beta-bot/memory/real.md',
      'orca-profile-index.json',
      'preview-folder-seed.v1.json',
      'profiles/local-default/profile-state.db',
      'profiles/local-default/profile-state.db.authority'
    ])
    assert.equal(
      files.some((file) => /(^|\/)\.snapshot(\/|$)/.test(file)),
      false,
      'successful target contains no .snapshot residue'
    )
    assert.equal(
      files.some((file) => /\.db-(?:wal|shm|journal)$/.test(file)),
      false,
      'target contains no derived snapshot sidecars'
    )
    assert.ok(!files.some((file) => file.includes('work/') || file.includes('artifacts/')))
    assert.ok(!files.some((file) => file.includes('account-session') || file.includes('Local Storage')))

    const targetDb = new DatabaseSync(
      join(targetRoot, 'profiles', 'local-default', 'profile-state.db')
    )
    try {
      importer.validateSqliteSchema(targetDb)
      const documents = importer.readProfileStateDocuments(targetDb, 'local-default')
      assert.deepEqual([...documents.keys()].sort(), [
        'botOrder',
        'bots',
        'folderWorkspaces',
        'projectGroups',
        'ui'
      ])
      const bots = documents.get('bots')
      assert.equal(bots.length, 2)
      const alpha = bots.find((bot) => bot.id === 'alpha-bot')
      const beta = bots.find((bot) => bot.id === 'beta-bot')
      assert.ok(alpha && beta)
      assert.equal(alpha.avatar, null)
      assert.deepEqual(alpha.members, [])
      assert.equal(alpha.slack, null)
      assert.equal(alpha.linear, null)
      assert.equal(alpha.github, null)
      assert.equal(alpha.chatSessionId, null)
      assert.equal(alpha.paused, false)
      assert.deepEqual(alpha.notifications, {
        needsPermission: true,
        taskComplete: true,
        couldNotFinish: true
      })
      assert.equal(beta.paused, true)
      assert.equal(beta.linear, null)
      assert.equal(beta.github, null)
      assert.equal(beta.chatSessionId, null)
      assert.equal(Object.hasOwn(beta, 'shares'), false)
      assert.equal(Object.hasOwn(beta, 'secretToken'), false)
      assert.deepEqual(documents.get('botOrder'), ['beta-bot', 'alpha-bot'])
      const mirror = documents.get('ui').botSidebarFolders
      const parent = mirror.folders.find((folder) => folder.id === 'qa-parent')
      const child = mirror.folders.find((folder) => folder.id === 'qa-child')
      assert.deepEqual(parent.keys, ['folder:qa-child', 'local/alpha-bot'])
      assert.equal(child.parentId, 'qa-parent')
      assert.deepEqual(child.keys, ['local/beta-bot'])
      assert.ok(mirror.folders.some((folder) => folder.id === 'qa-empty' && folder.keys.length === 0))
      assert.equal(
        Number(
          Object.values(
            targetDb.prepare('SELECT COUNT(*) AS count FROM profile_state_automation_runs').get()
          )[0]
        ),
        0
      )
    } finally {
      targetDb.close()
    }
    const targetFiles = listRelativeFiles(targetRoot)
    for (const file of targetFiles) {
      const bytes = readFileSync(join(targetRoot, file))
      for (const marker of [
        'STABLE_ACCOUNT_SENTINEL',
        'STABLE_REMOTE_SENTINEL',
        'STABLE_CHROMIUM_SENTINEL',
        'HIDDEN_DS_STORE_SENTINEL',
        'TEXT_MEMORY_SENTINEL',
        'HIDDEN_DIR_SENTINEL',
        'not-imported'
      ]) {
        assert.equal(bytes.includes(Buffer.from(marker)), false, `${marker} leaked into ${file}`)
      }
    }
    const seedFile = seedModule.readSeed(targetRoot)
    assert.equal(seedFile.status, 'available')
    const layout = JSON.parse(seedFile.raw)
    assert.deepEqual(
      layout.folders.map((folder) => [folder.id, folder.name, folder.keys]),
      [
        ['qa-parent', 'Parent Folder', ['folder:qa-child', 'local/alpha-bot']],
        ['qa-child', 'Child Folder', ['local/beta-bot']],
        ['qa-empty', 'Empty Folder', []]
      ]
    )
    assert.deepEqual(layout.loose, [])

    const targetBeforeSecond = snapshotTree(targetRoot)
    const second = importer.importStableBots({
      sourceRoot: source.stableRoot,
      targetRoot,
      sourceHome: source.sourceHome,
      now: 9999
    })
    assert.equal(second.status, 'existing')
    assert.equal(second.importedBots, 0)
    assert.deepEqual(snapshotTree(targetRoot), targetBeforeSecond)
  } finally {
    source.db.close()
  }
})

test('private SQLite snapshot copies db and WAL without derived -shm and reads WAL-only rows', (t) => {
  const root = tempDir(t, 'import-snapshot-')
  const source = createV3Source(root)
  const snapshotDir = join(root, 'snapshot')
  mkdirSync(snapshotDir)
  const dbBytes = readFileSync(source.databasePath)
  const walBytes = readFileSync(`${source.databasePath}-wal`)
  const shmBytes = readFileSync(`${source.databasePath}-shm`)
  const dbStat = lstatSync(source.databasePath)
  const walStat = lstatSync(`${source.databasePath}-wal`)
  const shmStat = lstatSync(`${source.databasePath}-shm`)
  try {
    const snapshot = importer.readSourceIndexAndSnapshot(
      source.stableRoot,
      snapshotDir,
      source.sourceHome
    )
    assert.equal(snapshot.activeProfileId, 'local-default')
    const copied = readdirSync(snapshotDir).sort()
    assert.deepEqual(copied, ['profile-state.db', 'profile-state.db-wal'])
    assert.equal(copied.includes('profile-state.db-shm'), false)
    assert.equal(existsSync(snapshot.snapshotDb), true)
    const snapshotDb = new DatabaseSync(snapshot.snapshotDb)
    try {
      importer.validateSqliteSchema(snapshotDb)
      const documents = importer.readProfileStateDocuments(snapshotDb, 'local-default')
      const bots = documents.get('bots')
      assert.ok(Array.isArray(bots))
      assert.ok(bots.some((bot) => bot.id === 'alpha-bot'))
      assert.ok(bots.some((bot) => bot.id === 'beta-bot'))
      assert.equal(
        snapshotDb.prepare('SELECT value FROM profile_state_meta WHERE key = ?').get('revision')
          .value,
        '200000'
      )
      const automation = snapshotDb
        .prepare(
          'SELECT presence, revision, updated_at, content_hash FROM profile_state_automation_runs_meta'
        )
        .get()
      assert.equal(automation.presence, 'array')
      assert.equal(automation.revision, 150955)
      assert.equal(automation.updated_at, 1797695982552)
      assert.equal(automation.content_hash, 'a'.repeat(64))
      assert.ok(
        existsSync(`${snapshot.snapshotDb}-shm`),
        'SQLite rebuilt WAL index in private snapshot'
      )
    } finally {
      snapshotDb.close()
    }
    assert.equal(existsSync(`${source.databasePath}-shm`), true)
    assert.deepEqual(readFileSync(source.databasePath), dbBytes)
    assert.deepEqual(readFileSync(`${source.databasePath}-wal`), walBytes)
    assert.deepEqual(readFileSync(`${source.databasePath}-shm`), shmBytes)
    assert.equal(lstatSync(source.databasePath).mtimeMs, dbStat.mtimeMs)
    assert.equal(lstatSync(`${source.databasePath}-wal`).mtimeMs, walStat.mtimeMs)
    assert.equal(lstatSync(`${source.databasePath}-shm`).mtimeMs, shmStat.mtimeMs)
  } finally {
    source.db.close()
  }
})

function validationDb(config = {}) {
  const db = new DatabaseSync(':memory:')
  createSchema(db)
  db.prepare('INSERT INTO profile_state_meta (key, value) VALUES (?, ?)').run(
    'profile_id',
    'local-default'
  )
  db.prepare('INSERT INTO profile_state_meta (key, value) VALUES (?, ?)').run(
    'revision',
    config.profileRevision || '200000'
  )
  if (!config.missingAutomation) {
    const row = {
      domain: config.domain || 'automationRuns',
      presence: config.presence === undefined ? 'document' : config.presence,
      domain_version: config.domainVersion === undefined ? 1 : config.domainVersion,
      revision: config.revision === undefined
        ? (config.presence === 'document' ? 0 : 1)
        : config.revision,
      updated_at: config.updatedAt === undefined ? 0 : config.updatedAt,
      content_hash: config.hash === undefined
        ? (config.presence === 'null' || config.presence === 'array' ? 'a'.repeat(64) : '')
        : config.hash
    }
    db.prepare(
      'INSERT INTO profile_state_automation_runs_meta ' +
        '(domain, presence, domain_version, revision, updated_at, content_hash) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      row.domain,
      row.presence,
      row.domain_version,
      row.revision,
      row.updated_at,
      row.content_hash
    )
  }
  return db
}

test('automationRuns metadata accepts official document/absent/null/array shapes and rejects malformed rows', () => {
  const valid = [
    { presence: 'document', revision: 0, updatedAt: 0, hash: '' },
    { presence: 'absent', revision: 1, updatedAt: 0, hash: '' },
    { presence: 'null', revision: 1, updatedAt: 0, hash: 'a'.repeat(64) },
    {
      presence: 'array',
      revision: 150955,
      updatedAt: 1797695982552,
      hash: 'f'.repeat(64)
    },
    { presence: 'array', revision: 200000, updatedAt: 1, hash: 'b'.repeat(64) }
  ]
  for (const config of valid) {
    const db = validationDb(config)
    try {
      const docs = importer.readProfileStateDocuments(db, 'local-default')
      assert.equal(docs.size, 0)
    } finally {
      db.close()
    }
  }
  const invalid = [
    { presence: 'other' },
    { presence: 'document', revision: 1, hash: '' },
    { presence: 'document', updatedAt: 1, hash: '' },
    { presence: 'document', domainVersion: 2, hash: '' },
    { presence: 'document', hash: 'a'.repeat(64) },
    { presence: 'absent', revision: 0, hash: '' },
    { presence: 'absent', hash: 'a'.repeat(64) },
    { presence: 'null', revision: 0, hash: 'a'.repeat(64) },
    { presence: 'null', hash: '' },
    { presence: 'null', hash: 'abc' },
    { presence: 'array', revision: 0, hash: 'a'.repeat(64) },
    { presence: 'array', revision: 200001, hash: 'a'.repeat(64) },
    { presence: 'array', updatedAt: -1, hash: 'a'.repeat(64) },
    { presence: 'array', domainVersion: 0, hash: 'a'.repeat(64) },
    { presence: 'array', hash: 123 },
    { missingAutomation: true },
    { domain: 'automationRunsWrong' }
  ]
  for (const config of invalid) {
    const db = validationDb(config)
    try {
      assert.throws(
        () => importer.readProfileStateDocuments(db, 'local-default'),
        /automation runs/,
        JSON.stringify(config)
      )
    } finally {
      db.close()
    }
  }
})

test('source fingerprint hashes only whitelisted bot files and records directory entries without descending into work or artifacts', (t) => {
  const root = tempDir(t, 'fingerprint-')
  const source = createV3Source(root)
  try {
    const fingerprint = importer.fingerprintSource(source.stableRoot, source.sourceHome)
    const botsFingerprint = fingerprint.bots.find(
      (entry) => entry.path === source.botsRoot && entry.kind === 'bots-whitelist'
    )
    assert.ok(botsFingerprint && botsFingerprint.exists)
    assert.deepEqual([...botsFingerprint.hashedFiles].sort(), [
      'alpha-bot/MEMORY.md',
      'alpha-bot/SOUL.md',
      'alpha-bot/memory/nested/deep.md',
      'alpha-bot/memory/real.md',
      'beta-bot/MEMORY.md',
      'beta-bot/SOUL.md',
      'beta-bot/memory/nested/deep.md',
      'beta-bot/memory/real.md'
    ])
    assert.ok(botsFingerprint.total < 4096, `only whitelist bytes are hashed, got ${botsFingerprint.total}`)
    assert.ok(botsFingerprint.entries.some((entry) => entry.rel === 'unrelated-top-level.bin'))
    assert.ok(botsFingerprint.entries.some((entry) => entry.rel === 'alpha-bot/work'))
    assert.ok(
      botsFingerprint.entries.some(
        (entry) => entry.rel === 'alpha-bot/memory/.DS_Store' && entry.sha256 === undefined
      )
    )
    assert.ok(!botsFingerprint.entries.some((entry) => entry.rel.includes('/work/')))
    assert.ok(!botsFingerprint.entries.some((entry) => entry.rel.includes('/artifacts/')))
    assert.ok(!botsFingerprint.entries.some((entry) => entry.rel.includes('.hidden/')))

    const unrelatedFile = join(source.botsRoot, 'alpha-bot', 'work', 'large.bin')
    writeFileSync(unrelatedFile, Buffer.alloc(256 * 1024, 42))
    assert.deepEqual(
      importer.fingerprintSource(source.stableRoot, source.sourceHome),
      fingerprint,
      'changing an unused work file does not invalidate the whitelist fingerprint'
    )

    writeFileSync(join(source.botsRoot, 'alpha-bot', 'memory', 'real.md'), 'changed whitelisted memory')
    const changed = importer.fingerprintSource(source.stableRoot, source.sourceHome)
    assert.notDeepEqual(changed, fingerprint)
    writeFileSync(join(source.botsRoot, 'alpha-bot', 'memory', '.DS_Store'), 'changed hidden entry')
    writeFileSync(join(source.botsRoot, 'alpha-bot', 'memory', '.late-entry'), 'hidden')
    const hiddenChanged = importer.fingerprintSource(source.stableRoot, source.sourceHome)
    assert.notDeepEqual(hiddenChanged, changed)
  } finally {
    source.db.close()
  }
})

test('copyWhitelistedBotFiles skips hidden memory entries and txt files while copying markdown only', (t) => {
  const root = tempDir(t, 'copy-whitelist-')
  const sourceBotsRoot = join(root, 'source-bots')
  const targetBotsRoot = join(root, 'target-bots')
  const botDir = join(sourceBotsRoot, 'alpha-bot')
  mkdirSync(join(botDir, 'memory', 'nested'), { recursive: true })
  mkdirSync(join(botDir, 'memory', '.hidden'), { recursive: true })
  writeFileSync(join(sourceBotsRoot, 'unrelated-top-level.bin'), 'ignore')
  writeFileSync(join(botDir, 'SOUL.md'), 'soul')
  writeFileSync(join(botDir, 'MEMORY.md'), 'memory')
  writeFileSync(join(botDir, 'memory', 'allowed.md'), 'allowed')
  writeFileSync(join(botDir, 'memory', 'nested', 'also.MD'), 'nested allowed')
  writeFileSync(join(botDir, 'memory', 'note.txt'), 'txt rejected')
  writeFileSync(join(botDir, 'memory', '.DS_Store'), 'hidden rejected')
  writeFileSync(join(botDir, 'memory', '.hidden', 'secret.md'), 'hidden dir rejected')
  const copied = importer.copyWhitelistedBotFiles(sourceBotsRoot, targetBotsRoot, [
    { folder: 'alpha-bot' }
  ])
  assert.deepEqual(copied.importedFiles.sort(), [
    'alpha-bot/MEMORY.md',
    'alpha-bot/SOUL.md',
    'alpha-bot/memory/allowed.md',
    'alpha-bot/memory/nested/also.MD'
  ])
  assert.equal(existsSync(join(targetBotsRoot, 'alpha-bot', 'memory', 'note.txt')), false)
  assert.equal(existsSync(join(targetBotsRoot, 'alpha-bot', 'memory', '.DS_Store')), false)
  assert.equal(
    existsSync(join(targetBotsRoot, 'alpha-bot', 'memory', '.hidden', 'secret.md')),
    false
  )

  const rawBot = {
    id: 'alpha-bot',
    name: 'Alpha Bot',
    hostId: 'local',
    folder: 'alpha-bot',
    folderWorkspaceId: 'workspace-alpha',
    agent: 'codex',
    avatar: 'https://example.invalid/a.png',
    members: [{ id: 'a' }],
    slack: { channel: 'x' },
    linear: { issue: 1 },
    github: { repo: 'a/b' },
    chatSessionId: 'abc',
    shares: [{ token: 'nope' }],
    createdAt: 1,
    updatedAt: 2
  }
  const clean = importer.sanitizeBot(rawBot)
  assert.deepEqual(clean, {
    id: 'alpha-bot',
    name: 'Alpha Bot',
    hostId: 'local',
    folder: 'alpha-bot',
    folderWorkspaceId: 'workspace-alpha',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: {
      needsPermission: true,
      taskComplete: true,
      couldNotFinish: true
    },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 2
  })
})

test('legacy import requires explicit opt-in, SQLite indicators block downgrade, and failures leave no staging residue', (t) => {
  const root = tempDir(t, 'legacy-and-cleanup-')
  const stableRoot = join(root, 'orca')
  const sourceHome = join(root, 'home')
  const botsRoot = join(stableRoot, 'bots')
  mkdirSync(join(botsRoot, 'legacy-bot', 'memory'), { recursive: true })
  writeFileSync(join(botsRoot, 'legacy-bot', 'SOUL.md'), 'Legacy soul')
  writeFileSync(join(botsRoot, 'legacy-bot', 'memory', 'note.md'), 'Legacy note')
  const legacyData = {
    bots: [
      {
        id: 'legacy-bot',
        name: 'Legacy Bot',
        hostId: 'local',
        folder: 'legacy-bot',
        folderWorkspaceId: 'legacy-workspace',
        agent: 'codex',
        avatar: 'https://example.invalid/legacy.png',
        members: [{ id: 'legacy-member' }],
        createdAt: 1,
        updatedAt: 1
      }
    ],
    folderWorkspaces: [
      {
        id: 'legacy-workspace',
        name: 'Legacy Workspace',
        folderPath: join(botsRoot, 'legacy-bot'),
        connectionId: null,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    projectGroups: [
      {
        id: 'legacy-group',
        name: 'Bots',
        parentPath: botsRoot,
        connectionId: null,
        parentGroupId: null,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    ui: {
      botSidebarFolders: {
        folders: [{ id: 'legacy-folder', name: 'Legacy Folder', icon: 'Layers', folded: false, keys: ['local/legacy-bot'] }]
      }
    }
  }
  writeFileSync(join(stableRoot, 'orca-data.json'), JSON.stringify(legacyData))
  const targetA = join(root, 'preview-a')
  assert.throws(
    () =>
      importer.importStableBots({
        sourceRoot: stableRoot,
        targetRoot: targetA,
        sourceHome,
        now: 10
      }),
    /explicit --legacy opt-in/
  )
  assert.equal(existsSync(targetA), false)
  assert.deepEqual(
    readdirSync(root).filter((name) => name.startsWith('.nested-preview-import-')),
    []
  )
  const imported = importer.importStableBots({
    sourceRoot: stableRoot,
    targetRoot: targetA,
    sourceHome,
    legacy: true,
    now: 10
  })
  assert.equal(imported.status, 'imported')
  assert.equal(imported.sourceKind, 'legacy-json')
  assert.equal(imported.importedBots, 1)
  assert.deepEqual(
    listRelativeFiles(targetA).filter((file) => file.startsWith('bots/')),
    ['bots/legacy-bot/SOUL.md', 'bots/legacy-bot/memory/note.md']
  )

  mkdirSync(join(stableRoot, 'profiles'), { recursive: true })
  const targetB = join(root, 'preview-b')
  assert.throws(
    () =>
      importer.importStableBots({
        sourceRoot: stableRoot,
        targetRoot: targetB,
        sourceHome,
        legacy: true,
        now: 10
      }),
    /cannot be downgraded to legacy import/
  )
  assert.equal(existsSync(targetB), false)

  const sqliteRoot = join(root, 'sqlite-failure')
  const source = createV3Source(sqliteRoot)
  try {
    writeFileSync(join(source.botsRoot, 'alpha-bot', 'SOUL.md'), 'x'.repeat(2 * 1024 * 1024 + 1))
    const targetC = join(sqliteRoot, 'preview-c')
    assert.throws(
      () =>
        importer.importStableBots({
          sourceRoot: source.stableRoot,
          targetRoot: targetC,
          sourceHome: source.sourceHome,
          now: 10
        }),
      /exceeds 2097152 bytes/
    )
    assert.equal(existsSync(targetC), false)
    assert.deepEqual(
      readdirSync(sqliteRoot).filter((name) => name.startsWith('.nested-preview-import-')),
      []
    )
  } finally {
    source.db.close()
  }
})
