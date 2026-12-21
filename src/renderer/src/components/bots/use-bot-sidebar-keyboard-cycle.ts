import * as cycle from './bots-keyboard-cycle-publication'
import { useBotFolderPreviewUnfold } from './use-bot-folder-preview-unfold'

type PublicationArgs = Parameters<typeof cycle.useBotsKeyboardCyclePublication>[0]

export function useBotSidebarKeyboardCycle(
  botWorkspaceId: string | null,
  entries: PublicationArgs['entries'],
  foldersEnabled: boolean,
  listRef: PublicationArgs['listRef'],
  listShown: boolean,
  onOpenBot: () => void
) {
  cycle.useBotsKeyboardCyclePublication({ entries, foldersEnabled, listRef, listShown, onOpenBot })
  const active = cycle.useBotsActiveHome(botWorkspaceId, entries)
  const previewId = active.keyboardPreview?.botEntryKey
  useBotFolderPreviewUnfold(foldersEnabled, previewId)
  return { ...active, previewId }
}
