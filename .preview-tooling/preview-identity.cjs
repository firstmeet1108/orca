'use strict'

const VERSION = '1.4.316-preview.2'
const BASELINE_VERSION = '1.4.316'
const BASELINE_COMMIT = '2c4d6387ff75d332e5c5189f6b1e575cd877dfef'
const PRODUCT_NAME = 'Orca Nested Folders Preview'
const PACKAGE_NAME = 'orca-nested-folders-preview'
const APP_ID = 'world.firstmeet.orca-nested-folders-preview'
const EXECUTABLE_NAME = 'OrcaNestedFoldersPreview'
const EXECUTABLE_FILE = `${EXECUTABLE_NAME}.exe`
const INSTALLER_FILE = `${PRODUCT_NAME.replace(/ /g, '-')}-${VERSION}-windows-x64.exe`
const RELEASE_TAG = `nested-folders-preview-${VERSION}`
const BUILD_TAG_PREFIX = 'nested-folders-build-'
const PREVIEW_PROFILE_DIRECTORY = PRODUCT_NAME
const STABLE_APP_ID = 'com.stablyai.orca'
const OLD_GROUP_PREVIEW_APP_ID = 'world.firstmeet.orca-bot-groups-preview'
const PREVIEW_ENV = 'ORCA_NESTED_FOLDERS_PREVIEW'
const DISABLE_AOT_ENV = 'ORCA_DISABLE_BUN_AOT_RUNTIME'
const TEST_APP_DATA_ENV = 'ORCA_PREVIEW_TEST_APP_DATA'
const CANONICAL_FOLDER_KEY = 'orca.botSidebarFolders.v1'
const SEED_FILE = 'preview-folder-seed.v1.json'
const SEED_CONSUMED_FILE = 'preview-folder-seed.v1.consumed.json'
const DISABLED_MESSAGES = Object.freeze({
  updates: 'Desktop updates are disabled in Orca Nested Folders Preview.',
  cliPath: 'CLI PATH installation is disabled in Orca Nested Folders Preview.',
  uninstall: 'The in-app uninstaller is disabled in Orca Nested Folders Preview.'
})
const VERSION_PATTERN = /^(\d+\.\d+\.\d+)-preview\.(\d+)$/
const BUILD_TAG_PATTERN = /^nested-folders-build-([0-9a-f]{7})-(\d{14})$/
const COMMIT_PATTERN = /^[0-9a-f]{40}$/

function parsePreviewVersion(version) {
  const match = typeof version === 'string' ? VERSION_PATTERN.exec(version) : null
  return match ? { baseline: match[1], preview: Number(match[2]) } : null
}

function assertPreviewVersion(version, baseline = BASELINE_VERSION) {
  const parsed = parsePreviewVersion(version)
  if (!parsed) {
    throw new Error(`Preview version must match X.Y.Z-preview.N, got: ${String(version)}`)
  }
  if (baseline && parsed.baseline !== baseline) {
    throw new Error(`Preview version ${version} does not target baseline ${baseline}`)
  }
  return parsed
}

function assertCommit(commit) {
  if (typeof commit !== 'string' || !COMMIT_PATTERN.test(commit)) {
    throw new Error(`Expected a full lowercase 40-character Git commit, got: ${String(commit)}`)
  }
  return commit
}

module.exports = Object.freeze({
  VERSION,
  BASELINE_VERSION,
  BASELINE_COMMIT,
  PRODUCT_NAME,
  PACKAGE_NAME,
  APP_ID,
  EXECUTABLE_NAME,
  EXECUTABLE_FILE,
  INSTALLER_FILE,
  RELEASE_TAG,
  BUILD_TAG_PREFIX,
  PREVIEW_PROFILE_DIRECTORY,
  STABLE_APP_ID,
  OLD_GROUP_PREVIEW_APP_ID,
  PREVIEW_ENV,
  DISABLE_AOT_ENV,
  TEST_APP_DATA_ENV,
  CANONICAL_FOLDER_KEY,
  SEED_FILE,
  SEED_CONSUMED_FILE,
  DISABLED_MESSAGES,
  VERSION_PATTERN,
  BUILD_TAG_PATTERN,
  COMMIT_PATTERN,
  parsePreviewVersion,
  assertPreviewVersion,
  assertCommit
})
