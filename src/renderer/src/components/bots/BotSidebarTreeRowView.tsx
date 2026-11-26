import React from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import { botGroupMemberBots } from '../../../../shared/bots/bot-sidebar-entries'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarEntry as BotSidebarEntryRowView, BotSidebarDragFrame } from './BotSidebarEntry'
import { BotSidebarFolderRow } from './BotSidebarFolderRow'
import type { BotFolderDialogState } from './BotFolderDialogs'
import type { BotSidebarTreeRow } from './bot-sidebar-folder-rows'
import { botSidebarFolderDragBucket } from './bot-sidebar-folder-rows'

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>
type DragState = {
  draggingGroupId: string | null
  previewOffsetsById?: ReadonlyMap<string, number>
}

/** One rendered row of the Bots tree: a folder's own row, or a bot/group row in its folder. */
export function BotSidebarTreeRowView({
  row,
  bots,
  activeWorkspaceId,
  activeGroupId,
  draggable,
  dragState,
  onDragPointerDown,
  onOpenBot,
  onEditGroup,
  onDeleteGroup,
  onToggleFolder,
  onFolderDialog
}: {
  row: BotSidebarTreeRow<Entry>
  bots: readonly Bot[]
  activeWorkspaceId: string | null
  activeGroupId: string | null
  draggable: boolean
  dragState: DragState
  onDragPointerDown: (event: React.PointerEvent<HTMLElement>, id: string) => void
  onOpenBot: () => void
  onEditGroup: (group: BotGroup) => void
  onDeleteGroup: (group: BotGroup) => void
  onToggleFolder: (folderId: string) => void
  onFolderDialog: (state: BotFolderDialogState) => void
}): React.JSX.Element {
  if (row.kind === 'folder') {
    return (
      <BotSidebarFolderRow
        folder={row.folder}
        depth={row.depth}
        expanded={row.expanded}
        hasChildren={row.hasChildren}
        onToggle={() => onToggleFolder(row.folder.id)}
        onRename={() => onFolderDialog({ type: 'rename', folderId: row.folder.id })}
        onCreateChild={() => onFolderDialog({ type: 'create', parentId: row.folder.id })}
        onMove={() => onFolderDialog({ type: 'move', folderId: row.folder.id })}
        onRemove={() => onFolderDialog({ type: 'remove', folderId: row.folder.id })}
      />
    )
  }
  const entry = row.entry
  const entryDrag = draggable
    ? {
        bucket: botSidebarFolderDragBucket(row.folderId),
        index: row.bucketIndex,
        dragging: dragState.draggingGroupId === entry.id,
        settling: dragState.draggingGroupId !== null,
        offset: dragState.previewOffsetsById?.get(entry.id) ?? 0,
        onPointerDown: (event: React.PointerEvent<HTMLElement>) =>
          onDragPointerDown(event, entry.id)
      }
    : undefined
  return (
    <div style={{ paddingInlineStart: `min(${row.depth * 12}px, 40%)` }}>
      {entry.kind === 'group' ? (
        <BotSidebarDragFrame
          id={entry.id}
          drag={entryDrag}
          bucket={botSidebarFolderDragBucket(row.folderId)}
        >
          <BotGroupRow
            group={entry.group}
            home={entry.home}
            members={botGroupMemberBots(entry.group, bots)}
            isActive={activeGroupId === entry.group.id}
            onOpen={onOpenBot}
            onManageMembers={() => onEditGroup(entry.group)}
            onDelete={() => onDeleteGroup(entry.group)}
            dragHandle={draggable}
          />
        </BotSidebarDragFrame>
      ) : (
        <BotSidebarEntryRowView
          bot={entry.bot}
          home={entry.home}
          isActive={activeWorkspaceId === folderWorkspaceKey(entry.home.id)}
          onOpen={onOpenBot}
          drag={entryDrag}
        />
      )}
    </div>
  )
}
