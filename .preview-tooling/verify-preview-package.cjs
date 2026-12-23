'use strict'

const assert = require('node:assert/strict')
const { spawn, execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { once } = require('node:events')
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
const { createServer } = require('node:net')
const { dirname, isAbsolute, join, relative, resolve, sep } = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const identity = require('./preview-identity.cjs')
const hooks = require('./preview-builder-hooks.cjs')
const seed = require('./preview-folder-seed.cjs')
const importer = require('./preview-import.cjs')

const REPO_ROOT = resolve(__dirname, '..')
const RUNNER_MARKER = 'orca-nested-preview-verify-'
const FIXTURE_BOT_ONE = 'qa-local-bot'
const FIXTURE_BOT_TWO = 'qa-second-bot'
const FIXTURE_NAMES = Object.freeze({
  parent: 'QA Imported Folder',
  child: 'QA Imported Child',
  destination: 'QA Destination Folder',
  leaf: 'QA Deep Folder',
  botOne: 'QA Local Bot',
  botTwo: 'QA Second Bot'
})
const FIXTURE_SEEN_FEATURE_TIPS = Object.freeze([
  'chat-ui-here',
  'bots-teammate',
  'agent-session-search',
  'orca-cli',
  'cmd-j-palette',
  'voice-dictation',
  'chat-ui-here-rollout-v1',
  'chat-ui-here-v2'
])
const PROTECTED_UPDATE_PATTERN =
  /^(?:app-update\.ya?ml|latest(?:[-_.][A-Za-z0-9_.-]+)?\.(?:ya?ml|json)|preview-update[^/\\]*\.json)$/i

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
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

function assertRealDirectory(path, label) {
  const stats = tryLstat(path)
  if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`${label} must be a real directory: ${path}`)
  }
}

function assertRealFile(path, label) {
  const stats = tryLstat(path)
  if (!stats || stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${label} must be a regular file: ${path}`)
  }
  return stats
}

function parseArgs(argv) {
  const options = {
    mode: '',
    assets: '',
    license: '',
    unpacked: '',
    commit: process.env.ORCA_BUILD_COMMIT || ''
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (
      arg === '--mode' ||
      arg === '--assets' ||
      arg === '--license' ||
      arg === '--unpacked' ||
      arg === '--commit'
    ) {
      const value = argv[index + 1]
      if (!value) {
        throw new Error(`Missing value for ${arg}`)
      }
      index += 1
      if (arg === '--mode') {
        options.mode = value
      }
      if (arg === '--assets') {
        options.assets = value
      }
      if (arg === '--license') {
        options.license = value
      }
      if (arg === '--unpacked') {
        options.unpacked = value
      }
      if (arg === '--commit') {
        options.commit = value
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (options.mode !== 'static' && options.mode !== 'runner') {
    throw new Error(
      'Usage: verify-preview-package.cjs --mode static|runner --assets <dir> --license <LICENSE> --commit <sha> [--unpacked <dir>]'
    )
  }
  if (!options.assets || !options.license) {
    throw new Error('Both --assets and --license are required')
  }
  identity.assertCommit(options.commit)
  return options
}

function readPeInfo(path) {
  const bytes = readFileSync(path)
  if (bytes.length < 64 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
    throw new Error(`File is not a valid MZ executable: ${path}`)
  }
  const peOffset = bytes.readUInt32LE(0x3c)
  if (peOffset + 24 > bytes.length) {
    throw new Error(`PE header offset is outside the file: ${path}`)
  }
  if (bytes.subarray(peOffset, peOffset + 4).toString('binary') !== 'PE\u0000\u0000') {
    throw new Error(`Missing PE signature: ${path}`)
  }
  return {
    machine: bytes.readUInt16LE(peOffset + 4),
    peOffset
  }
}

function parseChecksums(text) {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.endsWith('\n')) {
    throw new Error('SHA256SUMS.txt must end with a newline')
  }
  const lines = normalized.slice(0, -1).split('\n')
  if (lines.length !== 2) {
    throw new Error(`SHA256SUMS.txt must contain exactly two lines, got ${lines.length}`)
  }
  const entries = new Map()
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$/.exec(line)
    if (!match) {
      throw new Error(`Invalid SHA256SUMS.txt line: ${JSON.stringify(line)}`)
    }
    if (entries.has(match[2])) {
      throw new Error(`Duplicate SHA256SUMS.txt entry: ${match[2]}`)
    }
    entries.set(match[2], match[1])
  }
  return entries
}

function findForbiddenUpdateFiles(root, output = []) {
  const stats = tryLstat(root)
  if (!stats || stats.isSymbolicLink()) {
    return output
  }
  if (stats.isFile()) {
    const name = root.slice(root.lastIndexOf(sep) + 1)
    if (PROTECTED_UPDATE_PATTERN.test(name) || name.toLowerCase().endsWith('.blockmap')) {
      output.push(root)
    }
    return output
  }
  if (!stats.isDirectory()) {
    return output
  }
  for (const name of readdirSync(root)) {
    if (name === 'node_modules' || name === 'app.asar.unpacked') {
      continue
    }
    findForbiddenUpdateFiles(join(root, name), output)
  }
  return output
}

function verifyStaticAssets(options) {
  const assetsDir = resolve(options.assetsDir || options.assets)
  const licensePath = resolve(options.licensePath || options.license)
  const unpackedDir =
    options.unpackedDir || options.unpacked
      ? resolve(options.unpackedDir || options.unpacked)
      : null
  const commit = options.commit
  identity.assertCommit(commit)
  if (process.env.ORCA_BUILD_COMMIT && process.env.ORCA_BUILD_COMMIT !== commit) {
    throw new Error(
      `ORCA_BUILD_COMMIT ${process.env.ORCA_BUILD_COMMIT} does not match --commit ${commit}`
    )
  }
  assertRealDirectory(assetsDir, 'Release asset directory')
  assertRealFile(licensePath, 'License source')
  const expectedNames = ['LICENSE', 'SHA256SUMS.txt', identity.INSTALLER_FILE].sort()
  const actualNames = readdirSync(assetsDir).sort()
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
    throw new Error(
      `Release assets must be exactly ${expectedNames.join(', ')}, got ${actualNames.join(', ')}`
    )
  }
  const installerPath = join(assetsDir, identity.INSTALLER_FILE)
  const installerStats = assertRealFile(installerPath, 'Installer')
  if (installerStats.size <= 1024) {
    throw new Error(`Installer is unexpectedly small: ${installerStats.size} bytes`)
  }
  const installerPe = readPeInfo(installerPath)
  const installerBytes = readFileSync(installerPath)
  const installerHash = sha256(installerBytes)
  const assetLicenseBytes = readFileSync(join(assetsDir, 'LICENSE'))
  const canonicalLicensePath = join(REPO_ROOT, 'LICENSE')
  if (existsSync(canonicalLicensePath)) {
    const canonicalLicenseBytes = readFileSync(canonicalLicensePath)
    if (!canonicalLicenseBytes.equals(assetLicenseBytes)) {
      throw new Error('Packaged LICENSE bytes do not match repository LICENSE')
    }
  }
  if (!assetLicenseBytes.equals(readFileSync(licensePath))) {
    throw new Error('Packaged LICENSE bytes do not match --license input')
  }
  const licenseHash = sha256(assetLicenseBytes)
  const checksums = parseChecksums(readFileSync(join(assetsDir, 'SHA256SUMS.txt'), 'utf8'))
  const checksumNames = [...checksums.keys()].sort()
  if (
    JSON.stringify(checksumNames) !== JSON.stringify(['LICENSE', identity.INSTALLER_FILE].sort())
  ) {
    throw new Error(`SHA256SUMS.txt names are wrong: ${checksumNames.join(', ')}`)
  }
  if (checksums.get(identity.INSTALLER_FILE) !== installerHash) {
    throw new Error('Installer SHA-256 does not match SHA256SUMS.txt')
  }
  if (checksums.get('LICENSE') !== licenseHash) {
    throw new Error('LICENSE SHA-256 does not match SHA256SUMS.txt')
  }

  let unpackedSummary = null
  if (unpackedDir) {
    assertRealDirectory(unpackedDir, 'Unpacked application directory')
    const resourcesDir = join(unpackedDir, 'resources')
    assertRealDirectory(resourcesDir, 'Unpacked resources directory')
    const previewResources = hooks.assertPreviewResources(resourcesDir, {
      version: identity.VERSION,
      appOutDir: unpackedDir
    })
    const unpackedPackage = JSON.parse(
      readFileSync(join(resourcesDir, 'app.asar.unpacked', 'out', 'package.json'), 'utf8')
    )
    if (unpackedPackage.version !== identity.VERSION) {
      throw new Error(
        `Unpacked package version ${String(unpackedPackage.version)} != ${identity.VERSION}`
      )
    }
    if (
      unpackedPackage.orcaPreview &&
      typeof unpackedPackage.orcaPreview.head === 'string' &&
      unpackedPackage.orcaPreview.head !== commit
    ) {
      throw new Error('Unpacked package commit metadata does not match --commit')
    }
    const executablePe = readPeInfo(join(unpackedDir, identity.EXECUTABLE_FILE))
    if (executablePe.machine !== 0x8664) {
      throw new Error(
        `Unpacked application is not x64 (PE machine 0x${executablePe.machine.toString(16)})`
      )
    }
    const forbidden = findForbiddenUpdateFiles(unpackedDir)
    if (forbidden.length > 0) {
      throw new Error(`Forbidden update files in unpacked app:\n${forbidden.join('\n')}`)
    }
    unpackedSummary = {
      executable: identity.EXECUTABLE_FILE,
      peMachine: '0x8664',
      version: identity.VERSION,
      resources: previewResources
    }
  }

  return {
    ok: true,
    mode: 'static',
    commit,
    assets: {
      directory: assetsDir,
      installer: {
        name: identity.INSTALLER_FILE,
        bytes: installerBytes.length,
        sha256: installerHash,
        peMachine: `0x${installerPe.machine.toString(16)}`
      },
      license: { name: 'LICENSE', bytes: assetLicenseBytes.length, sha256: licenseHash },
      checksums: Object.fromEntries(checksums)
    },
    unpacked: unpackedSummary
  }
}

function assertRunnerEnvironment(env = process.env) {
  if (env.GITHUB_ACTIONS !== 'true') {
    throw new Error('Runner verification is restricted to GitHub Actions (GITHUB_ACTIONS=true)')
  }
  if (typeof env.RUNNER_TEMP !== 'string' || !env.RUNNER_TEMP || !isAbsolute(env.RUNNER_TEMP)) {
    throw new Error('Runner verification requires an absolute RUNNER_TEMP directory')
  }
  if (process.platform !== 'win32') {
    throw new Error('Runner verification only supports Windows')
  }
}

function sortObject(value) {
  if (Array.isArray(value)) {
    return value.map(sortObject)
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortObject(value[key])])
    )
  }
  return value
}

function regQueryView(key, view) {
  try {
    const output = execFileSync('reg.exe', ['query', key, `/reg:${view}`], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const values = {}
    for (const line of output.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('HKEY_')) {
        continue
      }
      const match = /^(.+?)\s{2,}(REG_[A-Z_]+)(?:\s{2,}(.*))?$/.exec(trimmed)
      if (match) {
        values[match[1]] = { type: match[2], value: match[3] || '' }
      }
    }
    return sortObject(values)
  } catch (error) {
    if (error && error.status === 1) {
      return null
    }
    throw error
  }
}

function regQueryBothViews(key) {
  return {
    view64: regQueryView(key, '64'),
    view32: regQueryView(key, '32')
  }
}

function getRegistryValue(values, name) {
  if (!values) {
    return undefined
  }
  const match = Object.keys(values).find((key) => key.toLowerCase() === name.toLowerCase())
  return match ? values[match].value : undefined
}

function snapshotProtectedRegistry() {
  const guids = {
    stable: hooks.computeNsisGuid(identity.STABLE_APP_ID),
    oldPreview: hooks.computeNsisGuid(identity.OLD_GROUP_PREVIEW_APP_ID)
  }
  const keys = {}
  for (const guid of Object.values(guids)) {
    for (const hive of ['HKCU', 'HKLM']) {
      for (const name of [guid, `{${guid}}`]) {
        keys[`${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${name}`] =
          regQueryBothViews(
            `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${name}`
          )
        keys[`${hive}\\Software\\${name}`] = regQueryBothViews(`${hive}\\Software\\${name}`)
      }
    }
  }
  for (const key of [
    'HKCU\\Software\\Classes\\orca',
    'HKCU\\Software\\Classes\\orca-ide',
    'HKCU\\Software\\Classes\\orca-dev',
    'HKLM\\Software\\Classes\\orca',
    'HKCU\\Software\\Classes\\OrcaNestedFoldersPreview',
    'HKCU\\Environment',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
  ]) {
    keys[key] = regQueryBothViews(key)
  }
  return { guids, keys }
}

function snapshotShortcutDirectory(base) {
  if (!existsSync(base)) {
    return []
  }
  const results = []
  const previewShortcut = `${identity.PRODUCT_NAME}.lnk`.toLowerCase()
  const visit = (dir, depth) => {
    if (depth > 3) {
      return
    }
    const stats = tryLstat(dir)
    if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) {
      return
    }
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const child = tryLstat(path)
      if (!child || child.isSymbolicLink()) {
        continue
      }
      if (child.isDirectory()) {
        visit(path, depth + 1)
      } else if (
        child.isFile() &&
        name.toLowerCase().endsWith('.lnk') &&
        /orca/i.test(name) &&
        name.toLowerCase() !== previewShortcut
      ) {
        results.push({
          relative: relative(base, path).replace(/\\/g, '/'),
          size: child.size,
          mtimeMs: child.mtimeMs,
          sha256: sha256(readFileSync(path))
        })
      }
    }
  }
  visit(base, 0)
  return results
}

function snapshotShallowPath(path) {
  const stats = tryLstat(path)
  if (!stats) {
    return { exists: false }
  }
  if (stats.isSymbolicLink()) {
    return { exists: true, type: 'symlink', mtimeMs: stats.mtimeMs }
  }
  if (!stats.isDirectory()) {
    return { exists: true, type: 'file', size: stats.size, mtimeMs: stats.mtimeMs }
  }
  return {
    exists: true,
    type: 'dir',
    mtimeMs: stats.mtimeMs,
    entries: readdirSync(path)
      .sort()
      .map((name) => {
        const child = tryLstat(join(path, name))
        return {
          name,
          type: child
            ? child.isSymbolicLink()
              ? 'symlink'
              : child.isDirectory()
                ? 'dir'
                : 'file'
            : 'missing',
          mtimeMs: child ? child.mtimeMs : null
        }
      })
  }
}

function snapshotProtectedPaths(env = process.env) {
  const appData = env.APPDATA || join(env.USERPROFILE || '', 'AppData', 'Roaming')
  const localAppData = env.LOCALAPPDATA || join(env.USERPROFILE || '', 'AppData', 'Local')
  const profilePaths = [
    join(appData, 'orca'),
    join(appData, 'Orca'),
    join(appData, 'Orca Bot Groups Preview'),
    join(appData, 'Orca Nested Folders Preview'),
    join(localAppData, 'Programs', 'orca'),
    join(localAppData, 'Programs', 'Orca'),
    join(localAppData, 'Programs', 'Orca Bot Groups Preview'),
    join(localAppData, 'Programs', 'Orca Nested Folders Preview'),
    join(localAppData, 'Programs', 'orca-nested-folders-preview')
  ]
  return {
    profiles: Object.fromEntries(profilePaths.map((path) => [path, snapshotShallowPath(path)])),
    shortcuts: {
      startMenu: snapshotShortcutDirectory(
        join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      ),
      userDesktop: snapshotShortcutDirectory(join(env.USERPROFILE || '', 'Desktop')),
      publicDesktop: snapshotShortcutDirectory(join(env.PUBLIC || '', 'Desktop'))
    },
    pathEnv: env.PATH || env.Path || ''
  }
}

async function runCommand(file, args, options = {}) {
  const timeoutMs = options.timeoutMs || 120000
  return await new Promise((resolveRun, rejectRun) => {
    let child
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        env: options.env || process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      rejectRun(error)
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-32000)
    })
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-32000)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      rejectRun(error)
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (timedOut) {
        rejectRun(new Error(`Timed out after ${timeoutMs}ms: ${file} ${args.join(' ')}\n${stderr}`))
        return
      }
      const result = { code, signal, stdout, stderr }
      if (result.code !== 0 && !options.allowNonZero) {
        rejectRun(
          new Error(
            `Command failed (${result.code}): ${file} ${args.join(' ')}\nstdout:\n${stdout}\nstderr:\n${stderr}`
          )
        )
        return
      }
      resolveRun(result)
    })
  })
}

async function runPowerShell(script, options = {}) {
  return await runCommand(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    options
  )
}

async function queryJsonPowerShell(script, env = process.env) {
  const result = await runPowerShell(script, { env, timeoutMs: 30000 })
  const trimmed = result.stdout.trim()
  if (!trimmed) {
    return null
  }
  return JSON.parse(trimmed)
}

async function listOrcaProcesses(excludeRoot) {
  const result = await queryJsonPowerShell(
    "$ErrorActionPreference='Stop';" +
      '$items=@(Get-CimInstance Win32_Process | Where-Object {' +
      "$_.ExecutablePath -and $_.ExecutablePath -match '(?i)orca' -and " +
      '(-not $env:ORCA_VERIFY_EXCLUDE_ROOT -or -not $_.ExecutablePath.StartsWith($env:ORCA_VERIFY_EXCLUDE_ROOT,[System.StringComparison]::OrdinalIgnoreCase))' +
      '} | Sort-Object ProcessId | Select-Object ProcessId,Name,ExecutablePath);' +
      "if($items.Count -eq 0){''}else{$items | ConvertTo-Json -Compress -Depth 3}",
    { ...process.env, ORCA_VERIFY_EXCLUDE_ROOT: excludeRoot || '' }
  )
  if (!result) {
    return []
  }
  return Array.isArray(result) ? result : [result]
}

async function listPreviewProcesses(rootPath) {
  const result = await queryJsonPowerShell(
    "$ErrorActionPreference='Stop';" +
      '$items=@(Get-CimInstance Win32_Process | Where-Object {' +
      '$_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:ORCA_VERIFY_TARGET_ROOT,[System.StringComparison]::OrdinalIgnoreCase)' +
      '} | Sort-Object ProcessId | Select-Object ProcessId,Name,ExecutablePath);' +
      "if($items.Count -eq 0){''}else{$items | ConvertTo-Json -Compress -Depth 3}",
    { ...process.env, ORCA_VERIFY_TARGET_ROOT: rootPath }
  )
  if (!result) {
    return []
  }
  return Array.isArray(result) ? result : [result]
}

function snapshotTree(root) {
  const stats = tryLstat(root)
  if (!stats) {
    return { path: root, exists: false }
  }
  const entries = []
  const visit = (current, rel) => {
    const currentStats = lstatSync(current)
    if (currentStats.isSymbolicLink()) {
      entries.push({ rel, type: 'symlink', mtimeMs: currentStats.mtimeMs })
      return
    }
    if (currentStats.isDirectory()) {
      entries.push({ rel, type: 'dir', mtimeMs: currentStats.mtimeMs })
      for (const name of readdirSync(current).sort()) {
        visit(join(current, name), rel ? `${rel}/${name}` : name)
      }
      return
    }
    if (currentStats.isFile()) {
      const bytes = readFileSync(current)
      entries.push({
        rel,
        type: 'file',
        size: currentStats.size,
        mtimeMs: currentStats.mtimeMs,
        sha256: sha256(bytes)
      })
      return
    }
    entries.push({ rel, type: 'other', mtimeMs: currentStats.mtimeMs })
  }
  visit(root, '')
  return { path: root, exists: true, entries }
}

function readDiagnosticTail(filePath, maxChars = 60000) {
  try {
    const text = readFileSync(filePath, 'utf8')
    if (!text) {
      return `(empty: ${filePath})`
    }
    if (text.length <= maxChars) {
      return text
    }
    return `(truncated ${text.length - maxChars} chars from ${filePath})\n${text.slice(-maxChars)}`
  } catch (error) {
    return `(unavailable: ${filePath}: ${error instanceof Error ? error.message : String(error)})`
  }
}

function summarizeDirectory(root, maxDepth = 2, maxEntries = 150) {
  const stats = tryLstat(root)
  if (!stats) {
    return `(missing: ${root})`
  }
  const lines = []
  let truncated = false
  const visit = (current, rel, depth) => {
    if (lines.length >= maxEntries) {
      truncated = true
      return
    }
    const currentStats = tryLstat(current)
    if (!currentStats) {
      return
    }
    if (currentStats.isSymbolicLink()) {
      lines.push(`${rel || '.'} [symlink]`)
      return
    }
    if (currentStats.isDirectory()) {
      lines.push(`${rel || '.'}/`)
      if (depth >= maxDepth) {
        return
      }
      let names = []
      try {
        names = readdirSync(current).sort()
      } catch (error) {
        lines.push(`${rel || '.'} [unreadable: ${error.message}]`)
        return
      }
      for (const name of names) {
        visit(join(current, name), rel ? `${rel}/${name}` : name, depth + 1)
        if (lines.length >= maxEntries) {
          truncated = true
          return
        }
      }
      return
    }
    lines.push(`${rel || '.'}${currentStats.isFile() ? ` (${currentStats.size} bytes)` : ''}`)
  }
  visit(root, '', 0)
  if (truncated) {
    lines.push(`...(truncated at ${maxEntries} entries)`)
  }
  return lines.join('\n')
}

function canonicalJson(value) {
  return JSON.stringify(sortObject(value))
}

async function captureProtectedState(root) {
  return {
    registry: snapshotProtectedRegistry(),
    paths: snapshotProtectedPaths(),
    orcaProcesses: await listOrcaProcesses(root)
  }
}

function createSyntheticStable(root) {
  const stableRoot = join(root, 'orca')
  const sourceHome = join(root, 'home')
  const botsRoot = join(sourceHome, '.orca', 'bots')
  const profileDir = join(stableRoot, 'profiles', 'local-default')
  mkdirSync(profileDir, { recursive: true })
  mkdirSync(botsRoot, { recursive: true })
  for (const bot of [FIXTURE_BOT_ONE, FIXTURE_BOT_TWO]) {
    const botDir = join(botsRoot, bot)
    mkdirSync(join(botDir, 'memory', 'nested'), { recursive: true })
    mkdirSync(join(botDir, 'memory', '.hidden'), { recursive: true })
    mkdirSync(join(botDir, 'work'), { recursive: true })
    mkdirSync(join(botDir, 'artifacts'), { recursive: true })
    writeFileSync(join(botDir, 'SOUL.md'), `# ${bot}\nSynthetic soul\n`)
    writeFileSync(join(botDir, 'MEMORY.md'), `# ${bot}\nSynthetic memory\n`)
    writeFileSync(join(botDir, 'memory', 'real.md'), `# ${bot}\nVisible remembered fact\n`)
    writeFileSync(join(botDir, 'memory', 'nested', 'deep.md'), 'Nested visible memory\n')
    writeFileSync(join(botDir, 'memory', '.DS_Store'), 'hidden-memory-sentinel')
    writeFileSync(join(botDir, 'memory', 'note.txt'), 'txt-memory-sentinel')
    writeFileSync(join(botDir, 'memory', '.hidden', 'secret.md'), 'hidden-dir-sentinel')
    writeFileSync(join(botDir, 'work', 'payload.bin'), Buffer.alloc(128 * 1024, 7))
    writeFileSync(join(botDir, 'artifacts', 'out.bin'), Buffer.alloc(64 * 1024, 9))
  }
  for (const [relativePath, content] of [
    ['account-session.json.enc', 'STABLE_ACCOUNT_SECRET_SENTINEL'],
    ['remote-connections.json', 'STABLE_REMOTE_CONNECTION_SENTINEL'],
    ['Local Storage/leveldb/000001.log', 'STABLE_CHROMIUM_STORAGE_SENTINEL'],
    ['stale-session-sentinel.bin', 'STABLE_STALE_SESSION_SENTINEL']
  ]) {
    const path = join(stableRoot, ...relativePath.split('/'))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
  const profile = {
    id: 'local-default',
    name: 'Personal',
    kind: 'local',
    createdAt: 1,
    updatedAt: 1,
    lastOpenedAt: 1
  }
  writeFileSync(
    join(stableRoot, 'orca-profile-index.json'),
    `${JSON.stringify({ schemaVersion: 1, activeProfileId: 'local-default', profiles: [profile] }, null, 2)}\n`
  )
  const databasePath = join(profileDir, 'profile-state.db')
  writeFileSync(`${databasePath}.authority`, 'sqlite\n')
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(databasePath)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = 0;')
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
  const now = 1797695982552
  const docs = {
    bots: [
      {
        id: FIXTURE_BOT_ONE,
        name: FIXTURE_NAMES.botOne,
        hostId: 'local',
        folder: FIXTURE_BOT_ONE,
        folderWorkspaceId: 'qa-workspace-one',
        agent: 'codex',
        avatar: 'https://example.invalid/avatar.png',
        members: [{ id: 'member-one' }, { id: 'member-two' }],
        Slack: { token: 'not-real' },
        createdAt: 100,
        updatedAt: 100
      },
      {
        id: FIXTURE_BOT_TWO,
        name: FIXTURE_NAMES.botTwo,
        hostId: 'local',
        folder: FIXTURE_BOT_TWO,
        folderWorkspaceId: 'qa-workspace-two',
        agent: 'claude',
        avatar: null,
        paused: true,
        members: [],
        linear: { issue: 1 },
        github: { repo: 'example/repo' },
        chatSessionId: 'remote-chat-session',
        createdAt: 200,
        updatedAt: 200
      }
    ],
    folderWorkspaces: [
      {
        id: 'qa-workspace-one',
        projectGroupId: 'qa-bots-group',
        name: 'QA Bot One',
        folderPath: join(botsRoot, FIXTURE_BOT_ONE),
        connectionId: null,
        sortOrder: 0,
        createdAt: 100,
        updatedAt: 100
      },
      {
        id: 'qa-workspace-two',
        projectGroupId: 'qa-bots-group',
        name: 'QA Bot Two',
        folderPath: join(botsRoot, FIXTURE_BOT_TWO),
        connectionId: null,
        sortOrder: 1,
        createdAt: 200,
        updatedAt: 200
      }
    ],
    projectGroups: [
      {
        id: 'qa-bots-group',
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
            name: FIXTURE_NAMES.parent,
            icon: 'Layers',
            folded: false,
            keys: ['folder:qa-child']
          },
          {
            id: 'qa-child',
            name: FIXTURE_NAMES.child,
            icon: 'Book',
            folded: false,
            parentId: 'qa-parent',
            keys: [`local/${FIXTURE_BOT_ONE}`]
          },
          {
            id: 'qa-destination',
            name: FIXTURE_NAMES.destination,
            icon: 'Star',
            folded: false,
            keys: [`local/${FIXTURE_BOT_TWO}`]
          }
        ]
      }
    },
    botOrder: [FIXTURE_BOT_TWO, FIXTURE_BOT_ONE]
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const insertMeta = db.prepare('INSERT INTO profile_state_meta (key, value) VALUES (?, ?)')
    insertMeta.run('profile_id', 'local-default')
    insertMeta.run('revision', '200000')
    db.prepare(
      'INSERT INTO profile_state_automation_runs_meta ' +
        '(domain, presence, domain_version, revision, updated_at, content_hash) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('automationRuns', 'array', 1, 150955, now, 'a'.repeat(64))
    db.prepare(
      'INSERT INTO profile_state_automation_runs ' +
        '(run_id, ordinal, payload, content_hash, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('synthetic-run', 0, '{}', 'b'.repeat(64), 150955, now)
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
  for (const required of ['profile-state.db-wal', 'profile-state.db-shm']) {
    if (!existsSync(join(profileDir, required))) {
      throw new Error(`Synthetic WAL fixture did not create ${required}`)
    }
  }
  return { stableRoot, sourceHome, profileDir, db }
}

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise((done, fail) => server.close((error) => (error ? fail(error) : done())))
  return port
}

function loadPlaywright() {
  const { createRequire } = require('node:module')
  const localRequire = createRequire(join(REPO_ROOT, 'package.json'))
  try {
    return localRequire('playwright-core')
  } catch {
    return localRequire('@playwright/test')
  }
}

async function launchPreview({ installDir, root }) {
  const port = await freePort()
  const endpoint = `http://127.0.0.1:${port}`
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(ORCA_|ELECTRON_)/i.test(name))
  )
  const isolatedEnvRoot = join(root, 'isolated-env')
  const env = {
    ...inherited,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_PREVIEW_TEST_APP_DATA: root,
    ORCA_PREVIEW_DIAGNOSTICS: '1',
    APPDATA: join(isolatedEnvRoot, 'Roaming'),
    LOCALAPPDATA: join(isolatedEnvRoot, 'Local'),
    USERPROFILE: join(isolatedEnvRoot, 'home'),
    HOME: join(isolatedEnvRoot, 'home'),
    TMP: join(root, 'tmp'),
    TEMP: join(root, 'tmp'),
    ELECTRON_ENABLE_LOGGING: '1'
  }
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'TMP', 'TEMP']) {
    mkdirSync(env[key], { recursive: true })
  }
  const program = join(installDir, identity.EXECUTABLE_FILE)
  const child = spawn(program, [`--remote-debugging-port=${port}`, '--lang=en-US'], {
    cwd: installDir,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let spawnError
  let diagnostic = ''
  let lastCdpProbe = 'not polled yet'
  child.on('error', (error) => {
    spawnError = error
  })
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      diagnostic = (diagnostic + chunk.toString('utf8')).slice(-120000)
    })
  }
  const playwright = loadPlaywright()
  let browser
  try {
    const deadline = Date.now() + 90000
    let ready = false
    while (Date.now() < deadline && child.exitCode === null && !spawnError) {
      let pages = []
      try {
        const response = await fetch(`${endpoint}/json/list`, {
          signal: AbortSignal.timeout(1500)
        })
        const body = await response.text()
        lastCdpProbe = `HTTP ${response.status}: ${body.slice(0, 1500)}`
        if (response.ok) {
          pages = JSON.parse(body)
        }
      } catch (error) {
        lastCdpProbe = `request failed: ${error instanceof Error ? error.message : String(error)}`
      }
      if (pages.some((page) => page.type === 'page' && /index\.html/.test(page.url))) {
        ready = true
        break
      }
      await pause(250)
    }
    if (!ready) {
      let processSnapshot = '(unavailable)'
      try {
        processSnapshot = JSON.stringify(await listPreviewProcesses(installDir), null, 2)
      } catch (error) {
        processSnapshot = `(process query failed: ${error instanceof Error ? error.message : String(error)})`
      }
      const profileRoot = join(root, identity.PREVIEW_PROFILE_DIRECTORY)
      const failure = [
        `Preview renderer did not expose CDP (exit=${String(child.exitCode)}, signal=${String(child.signalCode)}, pid=${String(child.pid)}, spawn=${spawnError ? spawnError.message : 'none'})`,
        `Last CDP probe: ${lastCdpProbe}`,
        '--- wrapper startup diagnostics ---',
        readDiagnosticTail(join(root, 'preview-startup-diagnostic.log'), 40000),
        '--- isolated root entries ---',
        summarizeDirectory(root, 1, 100),
        '--- preview profile entries ---',
        summarizeDirectory(profileRoot, 3, 160),
        '--- matching preview processes ---',
        processSnapshot,
        '--- stdout/stderr tail ---',
        diagnostic
      ].join('\n')
      throw new Error(failure)
    }
    browser = await playwright.chromium.connectOverCDP(endpoint, { timeout: 15000 })
    let page = null
    const pageDeadline = Date.now() + 30000
    while (!page && Date.now() < pageDeadline) {
      page = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => /out\/renderer\/index\.html/.test(candidate.url()))
      if (!page) {
        await pause(200)
      }
    }
    if (!page) {
      throw new Error('Packaged desktop renderer page was not found over CDP')
    }
    page.setDefaultTimeout(45000)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.waitForFunction(() => Boolean(window.api?.updater?.getVersion))
    const rendererMessages = []
    page.on('console', (message) => {
      const type = message.type()
      if (type === 'error' || type === 'warning') {
        rendererMessages.push(`[${type}] ${message.text().slice(0, 600)}`)
        if (rendererMessages.length > 40) {
          rendererMessages.shift()
        }
      }
    })
    page.on('pageerror', (error) => {
      const text = error && error.message ? error.message : String(error)
      rendererMessages.push(`[pageerror] ${text.slice(0, 600)}`)
      if (rendererMessages.length > 40) {
        rendererMessages.shift()
      }
    })
    let stopReport = null
    return {
      child,
      page,
      getDiagnostic: () => diagnostic,
      getRendererMessages: () => [...rendererMessages],
      getStopReport: () => stopReport,
      async stop({ graceful = false } = {}) {
        // Playwright's connectOverCDP browser.close() only drops the CDP socket; Electron keeps
        // running. Chromium batches localStorage commits (~5s), so an abrupt kill can drop the
        // final folder layout. Ask the app to quit like a user first so Chromium flushes storage.
        const report = { startedAt: Date.now(), gracefulRequested: graceful, phases: [] }
        const exited = () => child.exitCode !== null || child.signalCode !== null
        const waitExit = async (ms) => {
          if (!exited()) {
            await Promise.race([once(child, 'exit'), pause(ms)]).catch(() => {})
          }
          return exited()
        }
        if (graceful && !exited()) {
          const started = Date.now()
          try {
            await Promise.race([
              page.evaluate(() => window.api?.app?.quit?.()).catch(() => {}),
              pause(2000)
            ])
          } catch {
            // The renderer may disappear while the app is quitting.
          }
          await waitExit(12000)
          report.phases.push({
            phase: 'app.quit',
            ms: Date.now() - started,
            exited: exited(),
            exitCode: child.exitCode,
            signalCode: child.signalCode
          })
        }
        if (!exited()) {
          const started = Date.now()
          try {
            await browser.close()
          } catch {
            // The CDP connection may already be closed by Electron.
          }
          await waitExit(5000)
          report.phases.push({
            phase: 'browser.close',
            ms: Date.now() - started,
            exited: exited(),
            exitCode: child.exitCode,
            signalCode: child.signalCode
          })
        }
        if (!exited()) {
          const started = Date.now()
          child.kill()
          await waitExit(3000)
          report.phases.push({
            phase: 'child.kill',
            ms: Date.now() - started,
            exited: exited(),
            exitCode: child.exitCode,
            signalCode: child.signalCode
          })
        }
        if (!exited()) {
          const started = Date.now()
          await runCommand('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
            allowNonZero: true,
            timeoutMs: 15000
          })
          await waitExit(3000)
          report.phases.push({
            phase: 'taskkill',
            ms: Date.now() - started,
            exited: exited(),
            exitCode: child.exitCode,
            signalCode: child.signalCode
          })
        }
        child.stdout.destroy()
        child.stderr.destroy()
        report.totalMs = Date.now() - report.startedAt
        report.forcedTermination = report.phases.some(
          (phase) => phase.phase === 'child.kill' || phase.phase === 'taskkill'
        )
        report.exitCode = child.exitCode
        report.signalCode = child.signalCode
        stopReport = report
        return report
      }
    }
  } catch (error) {
    try {
      await browser?.close()
    } catch {
      // Ignore cleanup errors.
    }
    if (child.exitCode === null) {
      child.kill()
      await Promise.race([once(child, 'exit'), pause(3000)]).catch(() => {})
    }
    child.stdout.destroy()
    child.stderr.destroy()
    const extra = diagnostic && !error.message.includes(diagnostic) ? `\n${diagnostic}` : ''
    throw new Error(`${error.message}${extra}`, { cause: error })
  }
}

function folderHeaderByName(page, name) {
  return page.locator('[data-bot-folder-header]').filter({
    has: page.getByText(name, { exact: true })
  })
}

async function waitVisible(locator, message) {
  try {
    await locator.waitFor({ state: 'visible' })
  } catch (error) {
    throw new Error(`${message}: ${error.message}`, { cause: error })
  }
}

async function waitHidden(locator, message) {
  try {
    await locator.waitFor({ state: 'hidden' })
  } catch (error) {
    throw new Error(`${message}: ${error.message}`, { cause: error })
  }
}

async function addChildFolder(page, parentName, childName) {
  await folderHeaderByName(page, parentName).click({ button: 'right' })
  await page
    .getByRole('menuitem', { name: /(?:new|create|add) (?:a )?(?:subfolder|child folder)/i })
    .click()
  const nameInput = page.getByRole('textbox', { name: /folder name/i })
  await nameInput.fill(childName)
  await nameInput.press('Enter')
  await waitVisible(folderHeaderByName(page, childName), `Created child folder ${childName}`)
}

async function revealFromFoldedFolder(page, folderName, botId, keyboard = false) {
  const entryKey = `local/${botId}`
  const shortcut = folderHeaderByName(page, folderName).locator(
    `[data-bot-folder-shortcut="${entryKey}"]`
  )
  await waitVisible(shortcut, `Folded folder has a shortcut for ${botId}`)
  await (keyboard ? shortcut.press('Enter') : shortcut.click())
  await page.waitForFunction((key) => {
    const focused = document.activeElement
    return (
      focused?.closest('[data-bot-sidebar-entry]')?.getAttribute('data-bot-sidebar-entry') === key
    )
  }, entryKey)
}

async function dropInto(page, source, destination) {
  const origin = await source.boundingBox()
  const target = await destination.boundingBox()
  if (!origin || !target) {
    throw new Error('Missing drag bounding box')
  }
  await page.mouse.move(origin.x + 24, origin.y + origin.height / 2)
  await page.mouse.down()
  try {
    await page.mouse.move(origin.x + 33, origin.y + origin.height / 2, { steps: 3 })
    await page.mouse.move(target.x + 30, target.y + target.height / 2, { steps: 12 })
    await page.locator('[data-bot-folder-drop="inside"]').first().waitFor({ state: 'attached' })
  } finally {
    await page.mouse.up()
  }
}

async function readCanonicalLayout(page) {
  const raw = await page.evaluate(
    (key) => window.localStorage.getItem(key),
    identity.CANONICAL_FOLDER_KEY
  )
  if (raw === null) {
    return null
  }
  return JSON.parse(raw)
}

function localStorageLevelDirs(profileRoot) {
  const dirs = []
  for (const candidate of [
    join(profileRoot, 'Local Storage', 'leveldb'),
    join(profileRoot, 'session', 'Local Storage', 'leveldb')
  ]) {
    if (existsSync(candidate)) {
      dirs.push(candidate)
    }
  }
  return dirs
}

function localStorageContainsRaw(profileRoot, raw) {
  const needles = [Buffer.from(raw, 'utf8'), Buffer.from(raw, 'utf16le')]
  const files = []
  let found = false
  for (const dir of localStorageLevelDirs(profileRoot)) {
    let names = []
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!/\.(?:log|ldb)$/i.test(name)) {
        continue
      }
      const path = join(dir, name)
      try {
        const stats = lstatSync(path)
        if (!stats.isFile() || stats.size > 64 * 1024 * 1024) {
          continue
        }
        const bytes = readFileSync(path)
        files.push({ path, size: stats.size })
        if (needles.some((needle) => needle.length > 0 && bytes.includes(needle))) {
          found = true
        }
      } catch {
        // A live LevelDB may rotate files while they are being read.
      }
    }
  }
  return { found, files }
}

async function waitForCanonicalPersisted(profileRoot, raw, timeoutMs = 20000) {
  const started = Date.now()
  let last = { found: false, files: [] }
  while (Date.now() - started <= timeoutMs) {
    last = localStorageContainsRaw(profileRoot, raw)
    if (last.found) {
      return { persisted: true, waitedMs: Date.now() - started, files: last.files }
    }
    await pause(200)
  }
  return { persisted: false, waitedMs: Date.now() - started, files: last.files }
}

async function describeRendererFolderState(page) {
  return page.evaluate(() => {
    const rectInfo = (node) => {
      const rect = node.getBoundingClientRect()
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        top: Math.round(rect.top)
      }
    }
    const folders = [...document.querySelectorAll('[data-bot-folder]')].map((node) => {
      const header = node.querySelector('[data-bot-folder-header]')
      const label = header?.querySelector('button[aria-expanded]')
      const style = getComputedStyle(node)
      return {
        id: node.getAttribute('data-bot-folder'),
        name: label ? label.textContent.trim() : (header?.textContent || '').trim().slice(0, 80),
        expanded: label ? label.getAttribute('aria-expanded') : null,
        rect: rectInfo(node),
        visible: style.visibility !== 'hidden' && style.display !== 'none'
      }
    })
    const entries = [...document.querySelectorAll('[data-bot-sidebar-entry]')].map((node) => ({
      id: node.getAttribute('data-bot-sidebar-entry'),
      text: (node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100),
      rect: rectInfo(node)
    }))
    const list = document.querySelector('[data-bot-sidebar-list]')
    return {
      canonical: window.localStorage.getItem('orca.botSidebarFolders.v1'),
      folders,
      entries,
      list: list
        ? {
            scrollTop: list.scrollTop,
            clientHeight: list.clientHeight,
            scrollHeight: list.scrollHeight
          }
        : null
    }
  })
}

async function describeRendererDialogs(page) {
  return page.evaluate(() => {
    const describe = (node) => ({
      tag: node.tagName.toLowerCase(),
      slot: node.getAttribute('data-slot'),
      role: node.getAttribute('role'),
      label: node.getAttribute('aria-label') || node.getAttribute('aria-labelledby'),
      state: node.getAttribute('data-state'),
      text: (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 800)
    })
    const isVisible = (node) => {
      const style = getComputedStyle(node)
      const rect = node.getBoundingClientRect()
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        rect.height > 0
      )
    }
    const overlays = [...document.querySelectorAll('[data-slot="dialog-overlay"]')]
    const dialogs = [
      ...document.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], [data-slot="dialog-content"]'
      )
    ]
    return {
      overlays: overlays.map(describe),
      dialogs: dialogs.map(describe),
      blocking: [...overlays, ...dialogs].filter(isVisible).map(describe),
      bodyMarkers: {
        modalOverlayOpen: document.body.hasAttribute('data-modal-overlay-open'),
        onboardingOverlayOpen: document.body.hasAttribute('data-onboarding-overlay-open')
      }
    }
  })
}

async function settlePreviewEducation(page) {
  await page.evaluate(
    async (seenIds) => {
      await window.api.ui.set({
        onboardingSettled: true,
        launchesSinceOnboardingClosed: 2,
        featureTipsSeenIds: seenIds,
        contextualToursAutoEligible: false,
        appRailIntroSeen: true,
        starNagCompleted: true
      })
    },
    [...FIXTURE_SEEN_FEATURE_TIPS]
  )
  const ui = await page.evaluate(() => window.api.ui.get())
  const missing = FIXTURE_SEEN_FEATURE_TIPS.filter((id) => !ui.featureTipsSeenIds?.includes(id))
  assert.deepEqual(missing, [], 'preview verification profile marks every feature tip seen')
  assert.equal(ui.onboardingSettled, true, 'preview verification profile is onboarding-settled')
  assert.equal(ui.contextualToursAutoEligible, false, 'contextual tours stay off in verification')
}

async function waitForCanonical(page, description, predicate) {
  const deadline = Date.now() + 20000
  let last = null
  while (Date.now() < deadline) {
    last = await readCanonicalLayout(page)
    if (last && predicate(last)) {
      return last
    }
    await pause(150)
  }
  throw new Error(
    `Canonical folder layout did not satisfy: ${description}\nLast layout: ${JSON.stringify(last)}`
  )
}

function findFolder(layout, name) {
  return layout.folders.find((folder) => folder.name === name)
}

function assertInitialCanonical(layout) {
  assert.ok(layout && Array.isArray(layout.folders) && Array.isArray(layout.loose), 'valid layout')
  const parent = findFolder(layout, FIXTURE_NAMES.parent)
  const child = findFolder(layout, FIXTURE_NAMES.child)
  const destination = findFolder(layout, FIXTURE_NAMES.destination)
  assert.ok(parent && child && destination, 'imported folders in canonical layout')
  assert.equal(parent.id, 'qa-parent')
  assert.equal(child.id, 'qa-child')
  assert.equal(destination.id, 'qa-destination')
  assert.ok(parent.keys.includes(`folder:${child.id}`), 'canonical parent links child')
  assert.ok(child.keys.includes(`local/${FIXTURE_BOT_ONE}`), 'canonical child contains bot one')
  assert.ok(
    destination.keys.includes(`local/${FIXTURE_BOT_TWO}`),
    'canonical destination contains bot two'
  )
}

function assertMovedCanonical(layout) {
  const parent = findFolder(layout, FIXTURE_NAMES.parent)
  const child = findFolder(layout, FIXTURE_NAMES.child)
  const destination = findFolder(layout, FIXTURE_NAMES.destination)
  const leaf = findFolder(layout, FIXTURE_NAMES.leaf)
  assert.ok(parent && child && destination && leaf, 'nested folders exist after edits')
  assert.ok(destination.keys.includes(`folder:${child.id}`), 'child moved under destination')
  assert.ok(!parent.keys.includes(`folder:${child.id}`), 'child removed from original parent')
  assert.ok(child.keys.includes(`folder:${leaf.id}`), 'leaf remains under child')
  assert.ok(!child.keys.includes(`local/${FIXTURE_BOT_ONE}`), 'bot one moved out of child')
  assert.ok(leaf.keys.includes(`local/${FIXTURE_BOT_ONE}`), 'bot one moved into leaf')
  assert.ok(
    destination.keys.includes(`local/${FIXTURE_BOT_TWO}`),
    'bot two remains under destination'
  )
}

async function verifyImportedProfile({ profileRoot, source, sourceSnapshotBefore }) {
  const profileFiles = []
  const collect = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const stats = tryLstat(path)
      if (!stats || stats.isSymbolicLink()) {
        continue
      }
      profileFiles.push(relative(profileRoot, path).replace(/\\/g, '/'))
      if (stats.isDirectory()) {
        collect(path)
      }
    }
  }
  collect(profileRoot)
  const snapshotResidue = profileFiles.filter((path) => /(^|\/)\.snapshot(\/|$)/.test(path))
  assert.equal(
    snapshotResidue.length,
    0,
    `Private import snapshot leaked into preview profile: ${snapshotResidue.join(', ')}`
  )
  for (const bot of [FIXTURE_BOT_ONE, FIXTURE_BOT_TWO]) {
    for (const relativeFile of [
      'SOUL.md',
      'MEMORY.md',
      'memory/real.md',
      'memory/nested/deep.md'
    ]) {
      const targetFile = join(profileRoot, 'bots', bot, ...relativeFile.split('/'))
      const sourceFile = join(source.sourceHome, '.orca', 'bots', bot, ...relativeFile.split('/'))
      assertRealFile(targetFile, `Imported bot file ${bot}/${relativeFile}`)
      assert.deepEqual(
        readFileSync(targetFile),
        readFileSync(sourceFile),
        `Imported bot file bytes changed: ${bot}/${relativeFile}`
      )
    }
    for (const forbidden of [
      'memory/.DS_Store',
      'memory/note.txt',
      'memory/.hidden/secret.md',
      'work/payload.bin',
      'artifacts/out.bin'
    ]) {
      assert.equal(
        existsSync(join(profileRoot, 'bots', bot, ...forbidden.split('/'))),
        false,
        `Non-whitelisted bot file was imported: ${bot}/${forbidden}`
      )
    }
  }
  const sentinels = [
    'STABLE_ACCOUNT_SECRET_SENTINEL',
    'STABLE_REMOTE_CONNECTION_SENTINEL',
    'STABLE_CHROMIUM_STORAGE_SENTINEL',
    'STABLE_STALE_SESSION_SENTINEL',
    'hidden-memory-sentinel',
    'txt-memory-sentinel',
    'hidden-dir-sentinel'
  ]
  for (const relativeFile of profileFiles) {
    const absolutePath = join(profileRoot, ...relativeFile.split('/'))
    const stats = tryLstat(absolutePath)
    if (!stats || !stats.isFile() || stats.size > 4 * 1024 * 1024) {
      continue
    }
    const bytes = readFileSync(absolutePath)
    for (const marker of sentinels) {
      if (bytes.includes(Buffer.from(marker, 'utf8'))) {
        throw new Error(`Stable-only sentinel ${marker} leaked into ${relativeFile}`)
      }
    }
  }
  const { DatabaseSync } = require('node:sqlite')
  const dbPath = join(profileRoot, 'profiles', 'local-default', 'profile-state.db')
  assertRealFile(dbPath, 'Preview profile database')
  const db = new DatabaseSync(dbPath)
  try {
    importer.validateSqliteSchema(db)
    const documents = importer.readProfileStateDocuments(db, 'local-default')
    // The importer checks its staged database is limited to bots, folderWorkspaces,
    // projectGroups, ui and botOrder before renaming it into place. After the real app boots,
    // official persistence saves its normalized complete state: it adds top-level metadata
    // such as schemaVersion and folds optional botOrder into bots when all agents are readable
    // by older builds.
    for (const domain of ['bots', 'folderWorkspaces', 'projectGroups', 'ui']) {
      assert.ok(documents.has(domain), `Imported domain missing after preview run: ${domain}`)
    }
    if (documents.has('schemaVersion')) {
      assert.equal(documents.get('schemaVersion'), 1, 'official persisted schemaVersion metadata')
    }
    for (const [domain, value] of documents) {
      const serialized = JSON.stringify(value)
      for (const marker of sentinels) {
        assert.equal(
          serialized.includes(marker),
          false,
          `Stable-only sentinel ${marker} leaked into profile-state domain ${domain}`
        )
      }
    }
    const bots = documents.get('bots')
    assert.ok(Array.isArray(bots) && bots.length === 2, 'two imported bots')
    const botOne = bots.find((bot) => bot.id === FIXTURE_BOT_ONE)
    assert.ok(botOne, 'bot one persisted')
    assert.equal(botOne.avatar, null)
    assert.deepEqual(botOne.members, [])
    assert.equal(botOne.slack, null)
    assert.equal(botOne.linear, null)
    assert.equal(botOne.github, null)
    assert.equal(botOne.chatSessionId, null)
    assert.equal(botOne.paused, false)
    assert.deepEqual(botOne.notifications, {
      needsPermission: true,
      taskComplete: true,
      couldNotFinish: true
    })
    for (const workspace of documents.get('folderWorkspaces') || []) {
      assert.equal(workspace.connectionId, null)
      assert.ok(workspace.folderPath.startsWith(join(profileRoot, 'bots')), 'workspace is local')
    }
    const automationRows = Number(
      Object.values(
        db.prepare('SELECT COUNT(*) AS count FROM profile_state_automation_runs').get()
      )[0]
    )
    assert.equal(automationRows, 0, 'automation run rows must not be imported')
  } finally {
    db.close()
  }
  const seedFile = seedModuleRead(profileRoot)
  assert.equal(seedFile.status, 'available', 'initial canonical seed file remains readable')
  const layout = JSON.parse(seedFile.raw)
  assertInitialCanonical(layout)
  assert.equal(
    seedModuleGetState(profileRoot).status,
    'consumed',
    'one-time seed was consumed by the real renderer preload'
  )
  assert.ok(
    existsSync(join(profileRoot, identity.SEED_CONSUMED_FILE)),
    'consumed marker exists after real renderer boot'
  )
  assert.deepEqual(
    snapshotTree(source.stableRoot),
    sourceSnapshotBefore.stableRoot,
    'Synthetic stable root changed during preview runs'
  )
  assert.deepEqual(
    snapshotTree(source.sourceHome),
    sourceSnapshotBefore.sourceHome,
    'Synthetic source home changed during preview runs'
  )
}

function seedModuleRead(profileRoot) {
  return seed.readSeed(profileRoot)
}

function seedModuleGetState(profileRoot) {
  return seed.getSeedState(profileRoot)
}

async function verifyRendererFlow({ installDir, root, profileRoot }) {
  const botOneRow = (page) => page.locator(`[data-bot-sidebar-entry="local/${FIXTURE_BOT_ONE}"]`)
  const botTwoRow = (page) => page.locator(`[data-bot-sidebar-entry="local/${FIXTURE_BOT_TWO}"]`)
  const app = await launchPreview({ installDir, root })
  const page = app.page
  let savedRaw = null
  let savedLayout = null
  let persistedReport = null
  try {
    const version = await page.evaluate(() => window.api.updater.getVersion())
    assert.equal(version, identity.VERSION, 'renderer updater version')
    const updateStatus = await page.evaluate(() => window.api.updater.getStatus())
    assert.equal(updateStatus.state, 'error')
    assert.equal(updateStatus.message, identity.DISABLED_MESSAGES.updates)
    assert.equal(updateStatus.retryable, false)
    const quitResult = await page.evaluate(() => window.api.updater.quitAndInstall())
    assert.deepEqual(quitResult, { accepted: false, reason: 'unsupported-install' })
    const readiness = await page.evaluate(() => window.api.updater.getInstallReadiness())
    assert.equal(readiness.ok, false)
    const cliStatus = await page.evaluate(() => window.api.cli.getInstallStatus())
    assert.equal(cliStatus.supported, false)
    assert.equal(cliStatus.pathConfigured, false)
    assert.equal(cliStatus.state, 'unsupported')
    await assert.rejects(
      page.evaluate(() => window.api.cli.install()),
      /CLI PATH installation is disabled/
    )
    await assert.rejects(
      page.evaluate(() => window.api.orcaUninstall.getPlan()),
      /in-app uninstaller is disabled/
    )

    await waitVisible(
      folderHeaderByName(page, FIXTURE_NAMES.parent),
      'Imported parent folder visible'
    )
    await waitVisible(
      folderHeaderByName(page, FIXTURE_NAMES.child),
      'Imported child folder visible'
    )
    await waitVisible(
      folderHeaderByName(page, FIXTURE_NAMES.destination),
      'Imported destination folder visible'
    )
    await waitVisible(botOneRow(page), 'Imported bot one visible')
    await waitVisible(botTwoRow(page), 'Imported bot two visible')
    const initialLayout = await waitForCanonical(
      page,
      'initial imported nested layout in renderer localStorage',
      (layout) => Boolean(layout && findFolder(layout, FIXTURE_NAMES.child))
    )
    assertInitialCanonical(initialLayout)
    assert.equal(
      await folderHeaderByName(page, FIXTURE_NAMES.parent)
        .locator('[data-bot-folder-bot-count]')
        .getAttribute('data-bot-folder-bot-count'),
      '1',
      'The parent counts a bot nested in its child'
    )
    const mirror = await page.evaluate(() => window.api.ui.get())
    assert.ok(
      mirror && Array.isArray(mirror.botSidebarFolders?.folders),
      'main UI mirror is present alongside canonical localStorage'
    )
    assert.ok(
      existsSync(join(profileRoot, identity.SEED_CONSUMED_FILE)),
      'consume marker written during first renderer boot'
    )

    await folderHeaderByName(page, FIXTURE_NAMES.parent).click()
    await waitHidden(folderHeaderByName(page, FIXTURE_NAMES.child), 'Parent collapse hides child')
    await waitHidden(botOneRow(page), 'Parent collapse hides nested bot')
    await waitVisible(
      folderHeaderByName(page, FIXTURE_NAMES.destination),
      'Sibling remains visible while parent is folded'
    )
    await revealFromFoldedFolder(page, FIXTURE_NAMES.parent, FIXTURE_BOT_ONE)
    await waitVisible(folderHeaderByName(page, FIXTURE_NAMES.child), 'Parent expand restores child')
    await waitVisible(botOneRow(page), 'Parent expand restores nested bot')

    await addChildFolder(page, FIXTURE_NAMES.child, FIXTURE_NAMES.leaf)
    const withLeaf = await waitForCanonical(
      page,
      'created leaf folder under imported child',
      (layout) => {
        const child = findFolder(layout, FIXTURE_NAMES.child)
        const leaf = findFolder(layout, FIXTURE_NAMES.leaf)
        return Boolean(child && leaf && child.keys.includes(`folder:${leaf.id}`))
      }
    )
    const leaf = findFolder(withLeaf, FIXTURE_NAMES.leaf)

    await dropInto(page, botOneRow(page), folderHeaderByName(page, FIXTURE_NAMES.leaf))
    await waitForCanonical(page, 'bot dragged into newly created leaf folder', (layout) => {
      const currentLeaf = layout.folders.find((folder) => folder.id === leaf.id)
      return Boolean(currentLeaf && currentLeaf.keys.includes(`local/${FIXTURE_BOT_ONE}`))
    })
    await waitVisible(botOneRow(page), 'Dragged bot remains visible inside leaf')

    await folderHeaderByName(page, FIXTURE_NAMES.child).click()
    await waitHidden(folderHeaderByName(page, FIXTURE_NAMES.leaf), 'Folding child hides leaf')
    await waitHidden(botOneRow(page), 'Folding child hides dragged bot')
    await folderHeaderByName(page, FIXTURE_NAMES.parent).click()
    await waitHidden(folderHeaderByName(page, FIXTURE_NAMES.child), 'Parent hides folded child')
    await revealFromFoldedFolder(page, FIXTURE_NAMES.parent, FIXTURE_BOT_ONE, true)
    await waitVisible(folderHeaderByName(page, FIXTURE_NAMES.leaf), 'Expand restores leaf')
    await waitVisible(botOneRow(page), 'Expand restores dragged bot')

    await dropInto(
      page,
      folderHeaderByName(page, FIXTURE_NAMES.child),
      folderHeaderByName(page, FIXTURE_NAMES.destination)
    )
    await waitForCanonical(page, 'child folder subtree dragged into destination', (layout) => {
      try {
        assertMovedCanonical(layout)
        return true
      } catch {
        return false
      }
    })

    await folderHeaderByName(page, FIXTURE_NAMES.destination).click()
    await waitHidden(folderHeaderByName(page, FIXTURE_NAMES.child), 'Destination fold hides child')
    await waitHidden(folderHeaderByName(page, FIXTURE_NAMES.leaf), 'Destination fold hides leaf')
    await waitHidden(botOneRow(page), 'Destination fold hides moved bot')
    await waitHidden(botTwoRow(page), 'Destination fold hides original bot')
    await folderHeaderByName(page, FIXTURE_NAMES.destination).click()
    await waitVisible(folderHeaderByName(page, FIXTURE_NAMES.child), 'Expand restores child')
    await waitVisible(folderHeaderByName(page, FIXTURE_NAMES.leaf), 'Expand restores leaf')
    await waitVisible(botOneRow(page), 'Expand restores moved bot')
    await waitVisible(botTwoRow(page), 'Expand restores destination bot')

    const finalLayout = await waitForCanonical(
      page,
      'moved nested layout persisted before shutdown',
      (layout) => {
        try {
          assertMovedCanonical(layout)
          return true
        } catch {
          return false
        }
      }
    )
    assertMovedCanonical(finalLayout)
    savedRaw = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      identity.CANONICAL_FOLDER_KEY
    )
    savedLayout = JSON.parse(savedRaw)
    persistedReport = await waitForCanonicalPersisted(profileRoot, savedRaw)
    // The import whitelist intentionally carries only bots, folders and layout. Mark
    // one-time education surfaces seen through the real IPC path so the restart
    // verification exercises folder restoration instead of a first-run feature tip.
    await settlePreviewEducation(page)
  } catch (error) {
    throw new Error(`${error.message}\n--- Electron diagnostics ---\n${app.getDiagnostic()}`, {
      cause: error
    })
  } finally {
    await app.stop({ graceful: true })
  }
  if (persistedReport && !persistedReport.persisted && savedRaw) {
    persistedReport = {
      ...persistedReport,
      afterGracefulStop: localStorageContainsRaw(profileRoot, savedRaw),
      stopReport: app.getStopReport()
    }
  }

  const restarted = await launchPreview({ installDir, root })
  try {
    const page = restarted.page
    try {
      await waitVisible(
        folderHeaderByName(page, FIXTURE_NAMES.destination),
        'Restarted destination folder visible'
      )
      await waitVisible(folderHeaderByName(page, FIXTURE_NAMES.child), 'Restarted child visible')
      await waitVisible(folderHeaderByName(page, FIXTURE_NAMES.leaf), 'Restarted leaf visible')
      await waitVisible(botOneRow(page), 'Restarted moved bot visible')
      await waitVisible(botTwoRow(page), 'Restarted destination bot visible')
      await pause(1200)
      const startupDialogs = await describeRendererDialogs(page)
      if (startupDialogs.blocking.length > 0) {
        throw new Error(
          `Unexpected startup dialog after restart: ${JSON.stringify(startupDialogs)}`
        )
      }
      const restartedRaw = await page.evaluate(
        (key) => window.localStorage.getItem(key),
        identity.CANONICAL_FOLDER_KEY
      )
      assert.equal(restartedRaw, savedRaw, 'Canonical localStorage survives restart unchanged')
      await folderHeaderByName(page, FIXTURE_NAMES.destination).click()
      await waitHidden(folderHeaderByName(page, FIXTURE_NAMES.child), 'Restart fold hides child')
      await waitHidden(botOneRow(page), 'Restart fold hides moved bot')
      await folderHeaderByName(page, FIXTURE_NAMES.destination).click()
      await waitVisible(
        folderHeaderByName(page, FIXTURE_NAMES.child),
        'Restart expand restores child'
      )
      await waitVisible(botOneRow(page), 'Restart expand restores bot')

      await page.evaluate(
        (key) => window.localStorage.removeItem(key),
        identity.CANONICAL_FOLDER_KEY
      )
      assert.equal(
        await page.evaluate(
          (key) => window.localStorage.getItem(key),
          identity.CANONICAL_FOLDER_KEY
        ),
        null,
        'canonical localStorage cleared for non-resurrection check'
      )
      await pause(1000)
    } catch (error) {
      let snapshot = null
      let mirror = null
      let dialogs = null
      let startupEducation = null
      try {
        snapshot = await describeRendererFolderState(page)
      } catch (snapshotError) {
        snapshot = {
          error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError)
        }
      }
      try {
        mirror = await page.evaluate(() => window.api.ui.get())
      } catch (mirrorError) {
        mirror = {
          error: mirrorError instanceof Error ? mirrorError.message : String(mirrorError)
        }
      }
      try {
        dialogs = await describeRendererDialogs(page)
      } catch (dialogError) {
        dialogs = {
          error: dialogError instanceof Error ? dialogError.message : String(dialogError)
        }
      }
      try {
        startupEducation = await page.evaluate(async () => {
          const ui = await window.api.ui.get()
          const onboarding = await window.api.onboarding.get()
          return {
            onboarding: {
              closedAt: onboarding?.closedAt ?? null,
              outcome: onboarding?.outcome ?? null
            },
            ui: {
              onboardingSettled: ui?.onboardingSettled ?? null,
              featureTipsSeenIds: ui?.featureTipsSeenIds ?? null,
              contextualToursAutoEligible: ui?.contextualToursAutoEligible ?? null
            }
          }
        })
      } catch (educationError) {
        startupEducation = {
          error: educationError instanceof Error ? educationError.message : String(educationError)
        }
      }
      let crashReports = 'missing'
      try {
        const crashReportsPath = join(profileRoot, 'crash-reports.json')
        if (existsSync(crashReportsPath)) {
          crashReports = readFileSync(crashReportsPath, 'utf8').slice(0, 2000)
        }
      } catch (crashReportsError) {
        crashReports = `error: ${crashReportsError instanceof Error ? crashReportsError.message : String(crashReportsError)}`
      }
      throw new Error(
        [
          error.message,
          '--- restart diagnostics ---',
          `Expected canonical layout before shutdown: ${savedRaw}`,
          `Canonical persisted before shutdown: ${JSON.stringify(persistedReport)}`,
          `First instance stop report: ${JSON.stringify(app.getStopReport())}`,
          `Restarted renderer state: ${JSON.stringify(snapshot)}`,
          `Restarted renderer dialogs: ${JSON.stringify(dialogs)}`,
          `Restarted startup education state: ${JSON.stringify(startupEducation)}`,
          `Restarted crash report store: ${crashReports}`,
          `Restarted main UI mirror folders: ${JSON.stringify(mirror?.botSidebarFolders ?? null)}`,
          `Restarted renderer messages: ${JSON.stringify(restarted.getRendererMessages())}`,
          `Restarted electron stderr tail: ${restarted.getDiagnostic().slice(-3000)}`
        ].join('\n'),
        { cause: error }
      )
    }
  } finally {
    await restarted.stop({ graceful: true })
  }

  const cleared = await launchPreview({ installDir, root })
  try {
    const page = cleared.page
    await waitVisible(
      page.locator(`[data-bot-sidebar-entry="local/${FIXTURE_BOT_ONE}"]`),
      'Ungrouped bot visible after canonical clear'
    )
    await pause(1500)
    assert.equal(
      await page.evaluate((key) => window.localStorage.getItem(key), identity.CANONICAL_FOLDER_KEY),
      null,
      'Consumed one-time seed must not resurrect after user clears canonical layout'
    )
    assert.equal(
      await folderHeaderByName(page, FIXTURE_NAMES.parent).count(),
      0,
      'Stale main UI mirror must not make folded folders appear after canonical layout is cleared'
    )
    assert.equal(
      await folderHeaderByName(page, FIXTURE_NAMES.destination).count(),
      0,
      'Cleared canonical folders do not reappear in renderer DOM'
    )
  } finally {
    await cleared.stop({ graceful: true })
  }
  return { savedRaw, savedLayout }
}

function normalizeWindowsPath(value) {
  return value
    .trim()
    .replace(/^"|"$/g, '')
    .replace(/[\\/]+$/g, '')
    .toLowerCase()
}

function findPreviewUninstallEntries() {
  const guid = hooks.computeNsisGuid(identity.APP_ID)
  const entries = []
  for (const hive of ['HKCU', 'HKLM']) {
    for (const name of [guid, `{${guid}}`]) {
      const key = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${name}`
      for (const view of ['64', '32']) {
        const values = regQueryView(key, view)
        if (values) {
          entries.push({ hive, view, key, values })
        }
      }
    }
  }
  return entries
}

function findPreviewInstallEntries() {
  const guid = hooks.computeNsisGuid(identity.APP_ID)
  const entries = []
  for (const hive of ['HKCU', 'HKLM']) {
    const key = `${hive}\\Software\\${guid}`
    for (const view of ['64', '32']) {
      const values = regQueryView(key, view)
      if (values) {
        entries.push({ hive, view, key, values })
      }
    }
  }
  return entries
}

function assertPreviewRegistry(installDir, uninstallerPath) {
  const expectedGuid = '4525c007-8bab-51f2-a85f-a2872bf0039a'
  const actualGuid = hooks.computeNsisGuid(identity.APP_ID)
  assert.equal(actualGuid, expectedGuid, 'Preview NSIS GUID must remain isolated and stable')
  const entries = findPreviewUninstallEntries()
  assert.ok(entries.length > 0, 'Preview uninstall registry entry exists after silent install')
  const userEntries = entries.filter((entry) => entry.hive === 'HKCU')
  assert.ok(userEntries.length > 0, 'Preview assisted install registers under HKCU by default')
  assert.equal(
    entries.filter((entry) => entry.hive === 'HKLM').length,
    0,
    'Preview current-user install must not register under HKLM'
  )
  for (const entry of userEntries) {
    assert.equal(getRegistryValue(entry.values, 'DisplayName'), identity.PRODUCT_NAME)
    assert.equal(getRegistryValue(entry.values, 'DisplayVersion'), identity.VERSION)
    const uninstallString = getRegistryValue(entry.values, 'UninstallString') || ''
    assert.ok(
      uninstallString.toLowerCase().includes(uninstallerPath.toLowerCase()),
      `UninstallString points to installed uninstaller: ${uninstallString}`
    )
  }
  const installEntries = findPreviewInstallEntries()
  assert.ok(
    installEntries.length > 0,
    'Preview installation registry entry exists after silent install'
  )
  const userInstallEntries = installEntries.filter((entry) => entry.hive === 'HKCU')
  assert.ok(
    userInstallEntries.length > 0,
    'Preview assisted install records InstallLocation under HKCU by default'
  )
  assert.equal(
    installEntries.filter((entry) => entry.hive === 'HKLM').length,
    0,
    'Preview current-user install must not record InstallLocation under HKLM'
  )
  for (const entry of userInstallEntries) {
    assert.equal(
      normalizeWindowsPath(getRegistryValue(entry.values, 'InstallLocation') || ''),
      normalizeWindowsPath(installDir),
      `Preview InstallLocation must match isolated directory (${entry.key} ${entry.view}-bit)`
    )
  }
}

async function getFileVersionInfo(exePath) {
  return await queryJsonPowerShell(
    "$ErrorActionPreference='Stop';" +
      `(Get-Item -LiteralPath '${exePath.replace(/'/g, "''")}').VersionInfo | ` +
      'Select-Object ProductName,ProductVersion,FileVersion,FileDescription | ConvertTo-Json -Compress'
  )
}

async function runCliVersion(installDir, root) {
  const cliPath = join(installDir, 'resources', 'bin', 'orca.exe')
  assertRealFile(cliPath, 'Packaged Windows CLI launcher')
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(ORCA_|ELECTRON_)/i.test(name))
  )
  const cliRoot = join(root, 'cli-isolated')
  const env = {
    ...inherited,
    ORCA_BACKGROUND_LAUNCH: '1',
    APPDATA: join(cliRoot, 'Roaming'),
    LOCALAPPDATA: join(cliRoot, 'Local'),
    USERPROFILE: join(cliRoot, 'home'),
    HOME: join(cliRoot, 'home'),
    TMP: join(cliRoot, 'tmp'),
    TEMP: join(cliRoot, 'tmp')
  }
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'TMP', 'TEMP']) {
    mkdirSync(env[key], { recursive: true })
  }
  const result = await runCommand(cliPath, ['--version'], {
    cwd: installDir,
    env,
    timeoutMs: 90000
  })
  const output = `${result.stdout}\n${result.stderr}`.trim()
  if (!output.includes(identity.VERSION)) {
    throw new Error(`CLI --version did not report ${identity.VERSION}:\n${output}`)
  }
  const aotDir = join(cliRoot, 'Roaming', identity.PRODUCT_NAME, 'runtime', 'bun-aot')
  assert.equal(
    existsSync(aotDir),
    false,
    'Preview CLI launcher must not install or select a Bun AOT runtime'
  )
  return output
}

async function waitForCondition(check, description, timeoutMs = 60000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      if (await check()) {
        return
      }
    } catch (error) {
      lastError = error
    }
    await pause(intervalMs)
  }
  throw new Error(
    `Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ''}`
  )
}

async function runRunnerVerification(options) {
  assertRunnerEnvironment()
  const staticResult = verifyStaticAssets({
    assetsDir: options.assetsDir,
    licensePath: options.licensePath,
    commit: options.commit
  })
  const assetsDir = resolve(options.assetsDir)
  const installerPath = join(assetsDir, identity.INSTALLER_FILE)
  const runnerTemp = process.env.RUNNER_TEMP
  const root = mkdtempSync(join(runnerTemp, RUNNER_MARKER))
  const installDir = join(root, 'preview-install')
  const profileRoot = join(root, identity.PREVIEW_PROFILE_DIRECTORY)
  const source = createSyntheticStable(root)
  const sourceSnapshotBefore = {
    stableRoot: snapshotTree(source.stableRoot),
    sourceHome: snapshotTree(source.sourceHome)
  }
  const protectedBefore = await captureProtectedState(root)
  let succeeded = false
  try {
    assert.equal(
      findPreviewUninstallEntries().length,
      0,
      'Preview must not be installed before verification'
    )
    assert.equal(
      findPreviewInstallEntries().length,
      0,
      'Preview installation registry entry must not exist before verification'
    )
    assert.equal(
      protectedBefore.paths.profiles[join(process.env.APPDATA, identity.PREVIEW_PROFILE_DIRECTORY)]
        ?.exists,
      false,
      'Real preview profile must not exist before isolated runner test'
    )

    const installResult = await runCommand(
      installerPath,
      ['/S', '/currentuser', `/D=${installDir}`],
      { cwd: root, timeoutMs: 300000 }
    )
    assert.equal(installResult.code, 0, 'Silent NSIS install exits zero')
    await waitForCondition(
      () => existsSync(join(installDir, identity.EXECUTABLE_FILE)),
      'installed preview executable',
      60000
    )

    const resourcesDir = join(installDir, 'resources')
    assertRealDirectory(installDir, 'Isolated installation directory')
    const resourceSummary = hooks.assertPreviewResources(resourcesDir, {
      version: identity.VERSION,
      appOutDir: installDir
    })
    const installedPe = readPeInfo(join(installDir, identity.EXECUTABLE_FILE))
    assert.equal(installedPe.machine, 0x8664, 'Installed desktop executable is Windows x64')
    const forbiddenFiles = findForbiddenUpdateFiles(installDir)
    assert.equal(
      forbiddenFiles.length,
      0,
      `Installed preview contains forbidden update files:\n${forbiddenFiles.join('\n')}`
    )
    const versionInfo = await getFileVersionInfo(join(installDir, identity.EXECUTABLE_FILE))
    const productVersion = String(versionInfo.ProductVersion || '')
    // Windows numeric PE version resources cannot carry a prerelease suffix.
    const normalizedProductVersion = `${identity.BASELINE_VERSION}.0`
    assert.ok(
      productVersion.includes(identity.VERSION) ||
        productVersion === normalizedProductVersion ||
        productVersion.startsWith(`${normalizedProductVersion} `),
      `Installed exe ProductVersion ${productVersion} does not identify ${identity.VERSION} (expected ${normalizedProductVersion})`
    )
    assert.equal(versionInfo.ProductName, identity.PRODUCT_NAME)
    const uninstallers = readdirSync(installDir)
      .filter((name) => /^Uninstall.*\.exe$/i.test(name))
      .map((name) => join(installDir, name))
    assert.equal(
      uninstallers.length,
      1,
      'Exactly one NSIS uninstaller exists in isolated directory'
    )
    const uninstallerPath = uninstallers[0]
    assertRealFile(uninstallerPath, 'NSIS uninstaller')
    assertPreviewRegistry(installDir, uninstallerPath)

    const startMenuShortcut = join(
      process.env.APPDATA,
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      `${identity.PRODUCT_NAME}.lnk`
    )
    const desktopShortcut = join(
      process.env.USERPROFILE || '',
      'Desktop',
      `${identity.PRODUCT_NAME}.lnk`
    )
    await waitForCondition(
      () => existsSync(startMenuShortcut),
      'preview Start Menu shortcut',
      15000
    )
    assert.equal(existsSync(desktopShortcut), false, 'Preview must not create a desktop shortcut')

    const cliOutput = await runCliVersion(installDir, root)
    const uiResult = await verifyRendererFlow({ installDir, root, profileRoot })
    assert.ok(uiResult.savedRaw && uiResult.savedLayout, 'Renderer persisted canonical layout')

    const previewProcesses = await listPreviewProcesses(installDir)
    assert.equal(
      previewProcesses.length,
      0,
      `Preview processes still running after renderer shutdown:\n${JSON.stringify(previewProcesses, null, 2)}`
    )
    await verifyImportedProfile({ profileRoot, source, sourceSnapshotBefore })

    const protectedAfterInstall = await captureProtectedState(root)
    assert.equal(
      canonicalJson(protectedAfterInstall),
      canonicalJson(protectedBefore),
      'Stable/old preview registry, shortcuts, profiles, PATH and processes changed during install/run'
    )

    const uninstallResult = await runCommand(uninstallerPath, ['/S'], {
      cwd: root,
      timeoutMs: 180000
    })
    assert.equal(uninstallResult.code, 0, 'Silent NSIS uninstall exits zero')
    await waitForCondition(
      () => !existsSync(installDir),
      'isolated install directory cleanup after uninstall',
      90000
    )
    await waitForCondition(
      () => findPreviewUninstallEntries().length === 0 && findPreviewInstallEntries().length === 0,
      'preview install and uninstall registry cleanup',
      30000
    )
    await waitForCondition(
      () => !existsSync(startMenuShortcut),
      'preview Start Menu shortcut cleanup',
      30000
    )
    assert.equal(existsSync(desktopShortcut), false, 'No desktop shortcut remains after uninstall')
    assertRealFile(
      join(profileRoot, 'profiles', 'local-default', 'profile-state.db'),
      'Preview profile database must survive uninstall'
    )
    await waitForCondition(
      async () => (await listPreviewProcesses(installDir)).length === 0,
      'preview background process cleanup after uninstall',
      30000
    )
    assert.deepEqual(
      snapshotTree(source.stableRoot),
      sourceSnapshotBefore.stableRoot,
      'Synthetic stable root changed after uninstall'
    )
    assert.deepEqual(
      snapshotTree(source.sourceHome),
      sourceSnapshotBefore.sourceHome,
      'Synthetic source home changed after uninstall'
    )
    const protectedAfterUninstall = await captureProtectedState(root)
    assert.equal(
      canonicalJson(protectedAfterUninstall),
      canonicalJson(protectedBefore),
      'Stable/old preview registry, shortcuts, profiles, PATH or processes changed after uninstall'
    )
    const previewRealProfile =
      protectedAfterUninstall.paths.profiles[
        join(process.env.APPDATA, identity.PREVIEW_PROFILE_DIRECTORY)
      ]
    assert.equal(
      previewRealProfile?.exists,
      false,
      'Isolated test launch must not create the real user preview profile'
    )
    succeeded = true
    return {
      ok: true,
      mode: 'runner',
      commit: options.commit,
      installDir,
      root,
      nsisGuid: resourceSummary.nsisGuid,
      rendererVersion: identity.VERSION,
      cliVersionOutput: cliOutput,
      versionInfo,
      stableSourceUnchanged: true,
      protectedStateUnchanged: true,
      profileRetainedAfterUninstall: true,
      static: staticResult
    }
  } finally {
    try {
      source.db.close()
    } catch {
      // Ignore cleanup errors.
    }
    if (succeeded) {
      rmSync(root, { recursive: true, force: true })
    } else {
      process.stderr.write(`[verify-preview-package] runner scratch retained at ${root}\n`)
    }
  }
}

if (require.main === module) {
  const options = parseArgs(process.argv.slice(2))
  const run =
    options.mode === 'static'
      ? Promise.resolve(
          verifyStaticAssets({
            assetsDir: options.assets,
            licensePath: options.license,
            unpackedDir: options.unpacked || null,
            commit: options.commit
          })
        )
      : runRunnerVerification({
          assetsDir: options.assets,
          licensePath: options.license,
          commit: options.commit
        })
  run
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    })
    .catch((error) => {
      process.stderr.write(`[verify-preview-package] ${error.stack || error.message}\n`)
      process.exitCode = 1
    })
}

module.exports = {
  parseArgs,
  verifyStaticAssets,
  assertRunnerEnvironment,
  runRunnerVerification,
  readPeInfo,
  parseChecksums,
  findForbiddenUpdateFiles
}
