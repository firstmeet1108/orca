import { botFolderId } from '../../../../shared/bots/bot-folder-tree'
import type { BotFolder } from './bot-sidebar-folders'

function folderHasSavedEntries(
  folders: readonly BotFolder[],
  savedIds: ReadonlySet<string>,
  id: string,
  seen: Set<string>
): boolean {
  if (seen.has(id)) {
    return false
  }
  seen.add(id)
  const folder = folders.find((item) => item.id === id)
  return (
    folder?.keys.some((key) => {
      const child = botFolderId(key)
      return child === undefined
        ? savedIds.has(key)
        : folders.some((item) => item.id === child) &&
            folderHasSavedEntries(folders, savedIds, child, seen)
    }) ?? false
  )
}

export function savedFolderFilter(
  folders: readonly BotFolder[],
  savedIds: ReadonlySet<string>
): (id: string) => boolean {
  return (id) => folderHasSavedEntries(folders, savedIds, id, new Set())
}

export function hasFolderedDropTarget(
  grouped: { byKey: ReadonlyMap<string, unknown> } | null | undefined,
  draggingId: string | null,
  draggedKeys: readonly string[]
): boolean {
  return Boolean(
    draggingId &&
    grouped &&
    draggedKeys.some((key) => grouped.byKey.has(key) || botFolderId(key) !== undefined)
  )
}
