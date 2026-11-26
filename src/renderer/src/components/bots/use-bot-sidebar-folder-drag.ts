import { useMemo } from 'react'
import type { ProjectGroupHeaderDragItem } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import type { BotSidebarTreeRow } from './bot-sidebar-folder-rows'
import { botSidebarFolderDragBucket } from './bot-sidebar-folder-rows'

type SortableBotEntry = { id: string } & (
  | { kind: 'bot'; bot: { sidebarOrder?: number } }
  | { kind: 'group'; group: { sidebarOrder?: number } }
)

/** One drag bucket per folder keeps manual reorders within siblings. */
export function useBotSidebarFolderDragBuckets<Entry extends SortableBotEntry>({
  entries,
  rows,
  folders,
  folderPlacements
}: {
  entries: readonly Entry[]
  rows: readonly BotSidebarTreeRow<Entry>[]
  folders: readonly { id: string }[]
  folderPlacements: Readonly<Record<string, string>>
}): {
  botIdsByBucket: Map<string, string[]>
  dragItemById: Map<string, ProjectGroupHeaderDragItem>
} {
  const botIdsByBucket = useMemo(() => {
    const buckets = new Map<string, string[]>()
    for (const row of rows) {
      if (row.kind !== 'entry') {
        continue
      }
      const bucket = botSidebarFolderDragBucket(row.folderId)
      const list = buckets.get(bucket) ?? []
      list.push(row.entry.id)
      buckets.set(bucket, list)
    }
    return buckets
  }, [rows])
  const dragItemById = useMemo(() => {
    const folderIds = new Set(folders.map((folder) => folder.id))
    const items = new Map<string, ProjectGroupHeaderDragItem>(
      entries.map((entry) => {
        const placed = entry.kind === 'bot' ? folderPlacements[entry.id] : undefined
        const item = entry.kind === 'bot' ? entry.bot : entry.group
        return [
          entry.id,
          {
            parentGroupId: placed !== undefined && folderIds.has(placed) ? placed : null,
            tabOrder: item.sidebarOrder ?? -1
          }
        ]
      })
    )
    for (const folder of folders) {
      items.set(folder.id, { parentGroupId: null, tabOrder: 0 })
    }
    return items
  }, [entries, folders, folderPlacements])
  return { botIdsByBucket, dragItemById }
}
