const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const os = require('node:os')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { test } = require('node:test')
const { importStableBots } = require('./preview-import.cjs')

function fixture() {
  const temp = mkdtempSync(join(os.tmpdir(), 'orca-preview-import-test-'))
  const appData = join(temp, 'AppData')
  const home = join(temp, 'home')
  const source = join(appData, 'orca')
  const target = join(appData, 'Orca Bot Groups Preview')
  const profile = join(source, 'profiles', 'local-default')
  const bot = join(home, '.orca', 'bots', 'test-bot')
  mkdirSync(profile, { recursive: true })
  mkdirSync(join(bot, 'memory'), { recursive: true })
  writeFileSync(join(bot, 'MEMORY.md'), 'Test memory')
  writeFileSync(join(bot, 'memory', 'project.md'), 'Test project notes')
  writeFileSync(join(bot, '.env'), 'secret that must stay local to stable')
  writeFileSync(join(source, 'account-session.json.enc'), 'test credentials')
  writeFileSync(join(source, 'orca-profile-index.json'), JSON.stringify({
    schemaVersion: 1,
    activeProfileId: 'local-default',
    profiles: [{ id: 'local-default', kind: 'cloud-linked', cloud: { accountId: 'test' } }]
  }))
  return { appData, home, source, profile, target }
}

test('imports committed WAL data and history into a separate local preview', () => {
  const paths = fixture()
  const state = new DatabaseSync(join(paths.profile, 'profile-state.db'))
  const groups = new DatabaseSync(join(paths.source, 'orchestration.db'))
  try {
    state.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE profile_state_documents (
        domain TEXT PRIMARY KEY, payload TEXT NOT NULL, content_hash TEXT NOT NULL
      );`)
    const saveDocument = state.prepare('INSERT INTO profile_state_documents VALUES (?, ?, ?)')
    for (const [domain, value] of Object.entries({
      bots: [{
        id: 'bot-test', name: 'Test Bot', hostId: 'local', agent: 'codex',
        folder: 'test-bot', folderWorkspaceId: 'workspace-test',
        lookAround: { on: true }, chatSessionId: 'live-session'
      }],
      folderWorkspaces: [{ id: 'workspace-test' }, { id: 'workspace-room' }],
      ui: { botSidebarFolders: { folders: [{ id: 'folder-test' }] } }
    })) {
      const json = JSON.stringify(value)
      saveDocument.run(domain, json, createHash('sha256').update(json).digest('hex'))
    }
    groups.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE bot_groups (id TEXT PRIMARY KEY, record TEXT);
      CREATE TABLE bot_group_messages (sequence INTEGER PRIMARY KEY, id TEXT, group_id TEXT, record TEXT);
      CREATE TABLE bot_group_pending (operation_id TEXT);`)
    groups.prepare('INSERT INTO bot_groups VALUES (?, ?)').run('group-test', JSON.stringify({
      id: 'group-test', name: 'Test Room', hostId: 'local', revision: 1, createdAt: 1,
      folder: 'test-room', folderWorkspaceId: 'workspace-room', replyMode: { kind: 'mentions' },
      members: [{ botId: 'bot-test', sessionId: 'room-test-session' }],
      remoteMembers: [{ environmentId: 'external' }]
    }))
    const upload = '00000000-1234-1234-1234-123456789012'
    const attachmentDirectory = join(paths.source, 'agent-session-attachments', upload)
    const file = join(attachmentDirectory, 'test.png')
    mkdirSync(attachmentDirectory, { recursive: true })
    writeFileSync(file, 'fixture image')
    groups.prepare('INSERT INTO bot_group_messages VALUES (?, ?, ?, ?)').run(
      1, 'message-test', 'group-test', JSON.stringify({
        author: { kind: 'owner' }, text: 'Committed to WAL', createdAt: 2,
        images: [{ name: 'test.png', path: file }, { path: join(paths.source, 'account-session.json.enc') }],
        turns: [{ operationId: 'saved', reply: 'Done' }, { operationId: 'running' }]
      })
    )
    groups.exec("INSERT INTO bot_group_pending VALUES ('running')")

    assert.deepEqual(importStableBots(paths), {
      status: 'imported', botCount: 1, groupCount: 1, messageCount: 1
    })
    const profile = JSON.parse(readFileSync(
      join(paths.target, 'profiles', 'local-default', 'orca-data.json'), 'utf8'
    ))
    assert.equal(profile.bots[0].lookAround.on, false)
    assert.equal(profile.bots[0].chatSessionId, null)
    assert.equal(profile.folderWorkspaces[1].folderPath, join(paths.target, 'bots', 'test-room'))
    assert.deepEqual(readdirSync(join(paths.target, 'bots', 'test-bot')).sort(), ['MEMORY.md', 'memory'])
    assert.equal(JSON.parse(readFileSync(join(paths.target, 'orca-profile-index.json'))).profiles[0].kind, 'local')

    const imported = new DatabaseSync(join(paths.target, 'orchestration.db'), { readOnly: true })
    try {
      const room = JSON.parse(imported.prepare('SELECT record FROM bot_groups').get().record)
      const message = JSON.parse(imported.prepare('SELECT record FROM bot_group_messages').get().record)
      assert.equal(room.members[0].botId, 'bot-test')
      assert.equal(room.remoteMembers, undefined)
      assert.equal(message.text, 'Committed to WAL')
      assert.deepEqual(message.turns, [{ operationId: 'saved', reply: 'Done' }])
      assert.equal(message.images.length, 1)
      assert.equal(message.images[0].path, join(paths.target, 'agent-session-attachments', upload, 'test.png'))
      assert.equal(readFileSync(message.images[0].path, 'utf8'), 'fixture image')
      assert.equal(imported.prepare("SELECT name FROM sqlite_schema WHERE name='bot_group_pending'").get(), undefined)
    } finally {
      imported.close()
    }
    assert.deepEqual(importStableBots(paths), { status: 'existing' })
    assert.equal(readFileSync(join(paths.source, 'account-session.json.enc'), 'utf8'), 'test credentials')
  } finally {
    groups.close()
    state.close()
  }
})

test('a corrupt stable profile does not publish a partial snapshot', () => {
  const paths = fixture()
  writeFileSync(join(paths.profile, 'profile-state.db'), 'bad sqlite file')
  assert.throws(() => importStableBots(paths))
  assert.deepEqual(readdirSync(paths.appData), ['orca'])
})

test('existing preview data wins even when stable cannot be read', () => {
  const paths = fixture()
  writeFileSync(join(paths.source, 'orca-profile-index.json'), 'bad JSON')
  mkdirSync(paths.target)
  writeFileSync(join(paths.target, 'keep.txt'), 'user preview data')
  assert.deepEqual(importStableBots(paths), { status: 'existing' })
  assert.equal(readFileSync(join(paths.target, 'keep.txt'), 'utf8'), 'user preview data')
})
