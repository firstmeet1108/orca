'use strict'

const { existsSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const PRODUCT_NAME = 'Orca Nested Folders Preview'
const APP_ID = 'world.firstmeet.orca-nested-folders-preview'
const PREVIEW_ENV = 'ORCA_NESTED_FOLDERS_PREVIEW'
const UPDATES_DISABLED = 'Desktop updates are disabled in Orca Nested Folders Preview.'
const CLI_DISABLED = 'CLI PATH installation is disabled in Orca Nested Folders Preview.'
const UNINSTALL_DISABLED = 'The in-app uninstaller is disabled in Orca Nested Folders Preview.'

const UPDATER_SLOT = `import type { UpdateStatus } from '../../shared/updater/update-status-types'
import { memoizeSuccessfulLoad } from '../../shared/concurrency/memoize-successful-load'

export type RegisteredUpdaterService = {
  getUpdateStatus: () => UpdateStatus
  isQuittingForUpdate: () => boolean
  isNativeUpdateInstallUnderWay: () => boolean
  applyTeamPolicyBeforeQuit: () => void
  applyAutomaticUpdatesSetting: () => void
}

const PREVIEW_UPDATES_DISABLED = '${UPDATES_DISABLED}'

function isPreviewBuild(): boolean {
  return process.env.${PREVIEW_ENV} === '1'
}

let registered: RegisteredUpdaterService | null = null
let startupUpdateInstallInProgress = false

export function registerUpdaterService(service: RegisteredUpdaterService): void {
  if (isPreviewBuild()) {
    return
  }
  registered = service
}

export function setStartupUpdateInstallInProgress(active: boolean): void {
  if (isPreviewBuild()) {
    return
  }
  startupUpdateInstallInProgress = active
}

export const loadUpdaterService = memoizeSuccessfulLoad(async () => {
  if (isPreviewBuild()) {
    throw new Error(PREVIEW_UPDATES_DISABLED)
  }
  return import('./updater-service')
})

export function getLoadedUpdateStatus(): UpdateStatus {
  if (isPreviewBuild()) {
    return { state: 'error', message: PREVIEW_UPDATES_DISABLED, retryable: false }
  }
  return registered ? registered.getUpdateStatus() : { state: 'idle' }
}

export function isQuittingForUpdate(): boolean {
  if (isPreviewBuild()) {
    return false
  }
  return startupUpdateInstallInProgress || (registered?.isQuittingForUpdate() ?? false)
}

export function isNativeUpdateInstallUnderWay(): boolean {
  if (isPreviewBuild()) {
    return false
  }
  return startupUpdateInstallInProgress || (registered?.isNativeUpdateInstallUnderWay() ?? false)
}

export function applyTeamPolicyBeforeQuit(): void {
  if (isPreviewBuild()) {
    return
  }
  registered?.applyTeamPolicyBeforeQuit()
}

export function applyAutomaticUpdatesSetting(): void {
  if (isPreviewBuild()) {
    return
  }
  registered?.applyAutomaticUpdatesSetting()
}
`

const PATCHES = [
  {
    file: 'src/main/startup/profile-startup/dev-instance-identity.ts',
    search: `const BASE_APP_NAME = 'Orca'
const BASE_APP_USER_MODEL_ID = 'com.stablyai.orca'`,
    replacement: `const BASE_APP_NAME = '${PRODUCT_NAME}'
const BASE_APP_USER_MODEL_ID = '${APP_ID}'`
  },
  {
    file: 'src/main/index.ts',
    search: `const preflightReady =
  !runMainCompileCacheGenerationPreflight(__dirname) &&
  !runWslHolderUninstallPreflight() &&
  !runAgentHooksUninstallPreflight() &&`,
    replacement: `const previewBuild = process.env.${PREVIEW_ENV} === '1'
const preflightReady =
  (previewBuild || !runMainCompileCacheGenerationPreflight(__dirname)) &&
  (previewBuild || !runWslHolderUninstallPreflight()) &&
  (previewBuild || !runAgentHooksUninstallPreflight()) &&`
  },
  {
    file: 'src/main/startup/open-routing/orca-protocol-registration.ts',
    search: `): boolean {
  if (options.platform !== 'win32' || !app.isPackaged || !options.desktopLaunch) {`,
    replacement: `): boolean {
  if (process.env.${PREVIEW_ENV} === '1') {
    return false
  }
  if (options.platform !== 'win32' || !app.isPackaged || !options.desktopLaunch) {`
  },
  {
    file: 'src/main/window/createMainWindow.ts',
    search: `    title: opts?.title ?? 'Orca',`,
    replacement: `    title: opts?.title ?? '${PRODUCT_NAME}',`
  },
  {
    file: 'src/main/startup/main-process-preflight.ts',
    search: `  configureRemoteServerUpdater(
    {
      getSnapshot: async (runtimeId) =>
        (await loadUpdaterService()).getRemoteServerUpdaterSnapshot(runtimeId),
      check: async (runtimeId, options) =>
        (await loadUpdaterService()).checkForRemoteServerUpdate(runtimeId, options),
      download: async (runtimeId) =>
        (await loadUpdaterService()).downloadRemoteServerUpdate(runtimeId),
      install: async (runtimeId, options) =>
        (await loadUpdaterService()).installRemoteServerUpdate(runtimeId, options)
    },
    state.isServeMode ? 'unsupported-headless-serve' : 'interactive'
  )`,
    replacement: `  if (process.env.${PREVIEW_ENV} !== '1') {
    configureRemoteServerUpdater(
      {
        getSnapshot: async (runtimeId) =>
          (await loadUpdaterService()).getRemoteServerUpdaterSnapshot(runtimeId),
        check: async (runtimeId, options) =>
          (await loadUpdaterService()).checkForRemoteServerUpdate(runtimeId, options),
        download: async (runtimeId) =>
          (await loadUpdaterService()).downloadRemoteServerUpdate(runtimeId),
        install: async (runtimeId, options) =>
          (await loadUpdaterService()).installRemoteServerUpdate(runtimeId, options)
      },
      state.isServeMode ? 'unsupported-headless-serve' : 'interactive'
    )
  }`
  },
  {
    file: 'src/main/updater/updater-service-slot.ts',
    search: `import type { UpdateStatus } from '../../shared/updater/update-status-types'
import { memoizeSuccessfulLoad } from '../../shared/concurrency/memoize-successful-load'

export type RegisteredUpdaterService = {
  getUpdateStatus: () => UpdateStatus
  isQuittingForUpdate: () => boolean
  isNativeUpdateInstallUnderWay: () => boolean
  applyTeamPolicyBeforeQuit: () => void
  applyAutomaticUpdatesSetting: () => void
}

let registered: RegisteredUpdaterService | null = null
let startupUpdateInstallInProgress = false

export function registerUpdaterService(service: RegisteredUpdaterService): void {
  registered = service
}

export function setStartupUpdateInstallInProgress(active: boolean): void {
  startupUpdateInstallInProgress = active
}

export const loadUpdaterService = memoizeSuccessfulLoad(() => import('./updater-service'))

export function getLoadedUpdateStatus(): UpdateStatus {
  return registered ? registered.getUpdateStatus() : { state: 'idle' }
}

export function isQuittingForUpdate(): boolean {
  return startupUpdateInstallInProgress || (registered?.isQuittingForUpdate() ?? false)
}

export function isNativeUpdateInstallUnderWay(): boolean {
  return startupUpdateInstallInProgress || (registered?.isNativeUpdateInstallUnderWay() ?? false)
}

export function applyTeamPolicyBeforeQuit(): void {
  registered?.applyTeamPolicyBeforeQuit()
}

export function applyAutomaticUpdatesSetting(): void {
  registered?.applyAutomaticUpdatesSetting()
}
`,
    replacement: UPDATER_SLOT
  },
  {
    file: 'src/main/updater/electron-updater-loader.ts',
    search: `export function loadElectronAutoUpdater(): ElectronAutoUpdater {
  // Loading validates app.getVersion(); defer until packaged-update guards pass.
  return (require('electron-updater') as { autoUpdater: ElectronAutoUpdater }).autoUpdater
}`,
    replacement: `export function loadElectronAutoUpdater(): ElectronAutoUpdater {
  if (process.env.${PREVIEW_ENV} === '1') {
    throw new Error('${UPDATES_DISABLED}')
  }
  // Loading validates app.getVersion(); defer until packaged-update guards pass.
  return (require('electron-updater') as { autoUpdater: ElectronAutoUpdater }).autoUpdater
}`
  },
  {
    file: 'src/main/updater/lifecycle/main-window-updater.ts',
    search: `export async function ensureAutoUpdaterConfigured(): Promise<void> {
  if (pendingAutoUpdaterSetup) {`,
    replacement: `export async function ensureAutoUpdaterConfigured(): Promise<void> {
  if (process.env.${PREVIEW_ENV} === '1') {
    return
  }
  if (pendingAutoUpdaterSetup) {`
  },
  {
    file: 'src/main/updater/lifecycle/main-window-updater.ts',
    search: `  options: UpdaterSetupHooks
): void {
  setImmediate(() => {`,
    replacement: `  options: UpdaterSetupHooks
): void {
  if (process.env.${PREVIEW_ENV} === '1') {
    return
  }
  setImmediate(() => {`
  },
  {
    file: 'src/main/updater/lifecycle/main-window-updater.ts',
    search: `  options?: UpdaterSetupHooks
): void {
  // Cold Windows/Defender makes electron-updater require slow (#7225); defer past paint, with a timer for crash-looping renderers.`,
    replacement: `  options?: UpdaterSetupHooks
): void {
  if (process.env.${PREVIEW_ENV} === '1') {
    return
  }
  // Cold Windows/Defender makes electron-updater require slow (#7225); defer past paint, with a timer for crash-looping renderers.`
  },
  {
    file: 'src/main/updater/lifecycle/updater-ipc-handlers.ts',
    search: `  for (const channel of UPDATER_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }

  ipcMain.handle('updater:getStatus', () => getLoadedUpdateStatus())`,
    replacement: `  for (const channel of UPDATER_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }

  if (process.env.${PREVIEW_ENV} === '1') {
    ipcMain.handle('updater:getStatus', () => getLoadedUpdateStatus())
    ipcMain.handle('updater:getVersion', () => app.getVersion())
    ipcMain.handle('updater:check', async () => undefined)
    ipcMain.handle('updater:download', async () => undefined)
    ipcMain.handle('updater:quitAndInstall', async () => ({
      accepted: false,
      reason: 'unsupported-install'
    }))
    ipcMain.handle('updater:getInstallReadiness', async () => ({
      ok: false,
      reason: 'unsupported-install'
    }))
    ipcMain.handle('updater:dismissNudge', async () => undefined)
    ipcMain.handle('updater:dismissAvailableUpdate', async () => undefined)
    ipcMain.handle('updater:snoozeRequiredUpdate', async (event) => {
      assertTrustedUpdaterRecoverySender(event)
      return undefined
    })
    ipcMain.handle('updater:getLinuxPackageInstallInstructions', async (event) => {
      assertTrustedUpdaterRecoverySender(event)
      return {
        ok: false,
        reason: 'no-package-manager',
        message: '${UPDATES_DISABLED}'
      }
    })
    ipcMain.handle('updater:showLinuxPackage', async (event) => {
      assertTrustedUpdaterRecoverySender(event)
      return undefined
    })
    ipcMain.handle('updater:listBuilds', async (_event, channel: ReleaseChannel) => {
      if (!RELEASE_CHANNELS.includes(channel)) {
        return { ok: false, channel, ...updaterCodedMessage('unknownReleaseChannel', { channel }) }
      }
      return { ok: false, channel, message: '${UPDATES_DISABLED}' }
    })
    return
  }

  ipcMain.handle('updater:getStatus', () => getLoadedUpdateStatus())`
  },
  {
    file: 'src/main/startup/main-window/main-window-actions.ts',
    search: `export function runUserInitiatedUpdateCheck(options?: UpdateCheckOptions): void {
  void import('../../updater/lifecycle/main-window-updater')`,
    replacement: `export function runUserInitiatedUpdateCheck(options?: UpdateCheckOptions): void {
  if (process.env.${PREVIEW_ENV} === '1') {
    return
  }
  void import('../../updater/lifecycle/main-window-updater')`
  },
  {
    file: 'src/main/startup/main-process-ready-foundation.ts',
    search: `  if (process.platform === 'win32' && app.isPackaged) {
    state.managedWslCliReconciliationStatus = 'pending'`,
    replacement: `  if (
    process.platform === 'win32' &&
    app.isPackaged &&
    process.env.${PREVIEW_ENV} !== '1'
  ) {
    state.managedWslCliReconciliationStatus = 'pending'`
  },
  {
    file: 'src/main/startup/main-process-ready.ts',
    search: `    if (process.platform === 'win32' && !state.isServeMode) {
      try {`,
    replacement: `    if (
      process.platform === 'win32' &&
      !state.isServeMode &&
      process.env.${PREVIEW_ENV} !== '1'
    ) {
      try {`
  },
  {
    file: 'src/main/ipc/register-core-handlers/lazy-setup-ipc-handlers.ts',
    search: `  registerLazyIpcHandleGroup(CLI_IPC_CHANNELS, async (ipc) => {
    const { registerCliHandlers } = await import('../cli')
    registerCliHandlers(ipc)
  })`,
    replacement: `  if (process.env.${PREVIEW_ENV} === '1') {
    for (const channel of CLI_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
    const cliStatus = {
      platform: process.platform,
      commandName: 'orca',
      commandPath: null,
      pathDirectory: null,
      pathConfigured: false,
      launcherPath: null,
      installMethod: null,
      supported: false,
      state: 'unsupported',
      currentTarget: null,
      unsupportedReason: 'platform_not_supported',
      detail: '${CLI_DISABLED}'
    }
    const wslStatus = {
      ...cliStatus,
      platform: 'linux',
      commandName: 'orca-ide'
    }
    const failDisabled = (): never => {
      throw new Error('${CLI_DISABLED}')
    }
    ipcMain.handle('cli:getInstallStatus', () => cliStatus)
    ipcMain.handle('cli:install', failDisabled)
    ipcMain.handle('cli:remove', failDisabled)
    ipcMain.handle('cli:getWslInstallStatus', () => wslStatus)
    ipcMain.handle('cli:installWsl', failDisabled)
    ipcMain.handle('cli:removeWsl', failDisabled)
  } else {
    registerLazyIpcHandleGroup(CLI_IPC_CHANNELS, async (ipc) => {
      const { registerCliHandlers } = await import('../cli')
      registerCliHandlers(ipc)
    })
  }`
  },
  {
    file: 'src/main/ipc/register-core-handlers/lazy-rare-ipc-handlers.ts',
    search: `import type { Store } from '../../persistence/loading-store/store'`,
    replacement: `import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'`
  },
  {
    file: 'src/main/ipc/register-core-handlers/lazy-rare-ipc-handlers.ts',
    search: `  registerLazyIpcHandleGroup(ORCA_UNINSTALL_IPC_CHANNELS, async (ipc) => {
    const { registerOrcaUninstallHandlers } = await import('../orca-uninstall')
    registerOrcaUninstallHandlers(store, ipc)
  })`,
    replacement: `  if (process.env.${PREVIEW_ENV} === '1') {
    for (const channel of ORCA_UNINSTALL_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
    const failDisabled = (): never => {
      throw new Error('${UNINSTALL_DISABLED}')
    }
    for (const channel of ORCA_UNINSTALL_IPC_CHANNELS) {
      ipcMain.handle(channel, failDisabled)
    }
  } else {
    registerLazyIpcHandleGroup(ORCA_UNINSTALL_IPC_CHANNELS, async (ipc) => {
      const { registerOrcaUninstallHandlers } = await import('../orca-uninstall')
      registerOrcaUninstallHandlers(store, ipc)
    })
  }`
  },
  {
    file: 'native/windows-cli-launcher/src/main.rs',
    search: `    let Some(resources_directory) = launcher.parent().and_then(Path::parent) else {
        fail(&format!(
            "Unable to locate Orca.exe next to \\"{}\\"",
            launcher.display()
        ))
    };
    let Some(app_directory) = resources_directory.parent() else {
        fail(&format!(
            "Unable to locate Orca.exe next to \\"{}\\"",
            resources_directory.display()
        ))
    };

    let electron_path = app_directory.join("Orca.exe");
    if !electron_path.is_file() {
        fail(&format!(
            "Unable to locate Orca.exe next to \\"{}\\"",
            resources_directory.display()
        ));
    }`,
    replacement: `    let Some(resources_directory) = launcher.parent().and_then(Path::parent) else {
        fail(&format!(
            "Unable to locate OrcaNestedFoldersPreview.exe next to \\"{}\\"",
            launcher.display()
        ))
    };
    let Some(app_directory) = resources_directory.parent() else {
        fail(&format!(
            "Unable to locate OrcaNestedFoldersPreview.exe next to \\"{}\\"",
            resources_directory.display()
        ))
    };

    let electron_path = app_directory.join("OrcaNestedFoldersPreview.exe");
    if !electron_path.is_file() {
        fail(&format!(
            "Unable to locate OrcaNestedFoldersPreview.exe next to \\"{}\\"",
            resources_directory.display()
        ));
    }`
  },
  {
    file: 'native/windows-cli-launcher/src/main.rs',
    search: `    env::set_var("ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER", "1");
    let requested_command = env::var("ORCA_CLI_COMMAND").unwrap_or_default();`,
    replacement: `    env::set_var("ORCA_WINDOWS_PACKAGED_CLI_LAUNCHER", "1");
    env::set_var("${PREVIEW_ENV}", "1");
    env::set_var("ORCA_DISABLE_BUN_AOT_RUNTIME", "1");
    if env::var_os("ORCA_USER_DATA_PATH")
        .filter(|value| !value.is_empty())
        .is_none()
    {
        if let Some(appdata) = env::var_os("APPDATA").filter(|value| !value.is_empty()) {
            env::set_var(
                "ORCA_USER_DATA_PATH",
                PathBuf::from(appdata).join("${PRODUCT_NAME}"),
            );
        }
    }
    let requested_command = env::var("ORCA_CLI_COMMAND").unwrap_or_default();`
  },
  {
    file: 'native/windows-cli-launcher/src/main.rs',
    search: `fn resolve_desktop_bun_aot_runtime(resources_directory: &Path) -> Option<PathBuf> {
    if env::var_os("ORCA_DISABLE_BUN_AOT_RUNTIME").as_deref() == Some(OsStr::new("1"))
        || should_use_electron_only_cli()`,
    replacement: `fn resolve_desktop_bun_aot_runtime(resources_directory: &Path) -> Option<PathBuf> {
    if env::var_os("${PREVIEW_ENV}").as_deref() == Some(OsStr::new("1"))
        || env::var_os("ORCA_DISABLE_BUN_AOT_RUNTIME").as_deref() == Some(OsStr::new("1"))
        || should_use_electron_only_cli()`
  },
  {
    file: 'native/windows-cli-launcher/build.rs',
    search: `    resource.set("ProductName", "Orca");
    resource.set("FileDescription", "Orca CLI Launcher");`,
    replacement: `    resource.set("ProductName", "${PRODUCT_NAME}");
    resource.set("FileDescription", "${PRODUCT_NAME} CLI Launcher");`
  }
]

function normalize(text) {
  return text.replace(/\r\n/g, '\n')
}

function eolFor(text) {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

function countOccurrences(haystack, needle) {
  let count = 0
  let offset = 0
  while (true) {
    const found = haystack.indexOf(needle, offset)
    if (found === -1) {
      return count
    }
    count += 1
    offset = found + needle.length
  }
}

function planPatches(repoRoot) {
  const grouped = new Map()
  for (const patch of PATCHES) {
    if (!grouped.has(patch.file)) {
      grouped.set(patch.file, [])
    }
    grouped.get(patch.file).push(patch)
  }
  const errors = []
  const outputs = []
  for (const [file, patches] of grouped) {
    const absolutePath = join(repoRoot, ...file.split('/'))
    if (!existsSync(absolutePath)) {
      errors.push(`${file}: file is missing`)
      continue
    }
    const original = readFileSync(absolutePath, 'utf8')
    const eol = eolFor(original)
    const originalLf = normalize(original)
    let content = originalLf
    for (const patch of patches) {
      const search = normalize(patch.search)
      const replacement = normalize(patch.replacement)
      const hits = countOccurrences(content, search)
      if (hits === 0) {
        if (replacement && countOccurrences(content, replacement) === 1) {
          continue
        }
        errors.push(`${file}: search anchor is missing or already partially drifted`)
        continue
      }
      if (hits > 1) {
        errors.push(`${file}: search anchor is not unique (${hits} matches)`)
        continue
      }
      content = content.slice(0, content.indexOf(search)) +
        replacement +
        content.slice(content.indexOf(search) + search.length)
    }
    if (content !== originalLf) {
      outputs.push({
        file,
        absolutePath,
        content: eol === '\r\n' ? content.replace(/\n/g, '\r\n') : content
      })
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    changedFiles: outputs.map((entry) => entry.file),
    outputs
  }
}

function validatePatches(repoRoot) {
  const plan = planPatches(repoRoot)
  return { ok: plan.ok, errors: plan.errors, changedFiles: plan.changedFiles }
}

function applyPatches(repoRoot) {
  const plan = planPatches(repoRoot)
  if (!plan.ok) {
    throw new Error(`Preview source patches failed validation:\n${plan.errors.join('\n')}`)
  }
  const staged = []
  try {
    for (const output of plan.outputs) {
      const temporary = `${output.absolutePath}.preview-patch-${process.pid}-${Date.now()}`
      writeFileSync(temporary, output.content, 'utf8')
      staged.push({ temporary, absolutePath: output.absolutePath })
    }
    for (const item of staged) {
      renameSync(item.temporary, item.absolutePath)
    }
  } catch (error) {
    for (const item of staged) {
      rmSync(item.temporary, { force: true })
    }
    throw error
  }
  return {
    appliedFiles: plan.changedFiles,
    alreadyAppliedFiles: [...new Set(PATCHES.map((patch) => patch.file))].filter(
      (file) => !plan.changedFiles.includes(file)
    )
  }
}

module.exports = {
  PATCHES,
  planPatches,
  validatePatches,
  applyPatches
}
