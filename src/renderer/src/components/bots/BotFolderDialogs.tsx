import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  addBotSidebarFolder,
  canMoveBotSidebarFolder,
  getBotSidebarFolderGroupKey,
  indexBotSidebarFolders,
  listBotSidebarFolders,
  moveBotSidebarFolder,
  removeBotSidebarFolder,
  renameBotSidebarFolder
} from '../../../../shared/bots/bot-sidebar-folders'
import { BotFolderNameDialog } from './BotFolderNameDialog'
import { BotFolderMoveDialog, botFolderDestinations } from './BotFolderMoveDialog'
import { BotFolderRemoveDialog } from './BotFolderRemoveDialog'
import { unfoldBotSidebarFolder } from './reveal-bot-sidebar-row'

export type BotFolderDialogState =
  | { type: 'create'; parentId: string | null }
  | { type: 'rename'; folderId: string }
  | { type: 'move'; folderId: string }
  | { type: 'remove'; folderId: string }

function newFolderId(): string {
  return `bot-folder-${createNonSecureContextUuid()}`
}

/** The folder menu's create, rename, move and remove dialogs; only one is open at a time. */
export function BotFolderDialogs({
  state,
  onClose
}: {
  state: BotFolderDialogState | null
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const view = useAppStore((s) => s.botSidebarView)
  const setView = useAppStore((s) => s.setBotSidebarView)
  const foldersById = indexBotSidebarFolders(view.folders)
  const target =
    state !== null && state.type !== 'create' ? foldersById.get(state.folderId) : undefined
  if (state === null) {
    return null
  }
  if (state.type !== 'create' && !target) {
    return null
  }
  const rootName = t('bots.folders.root', 'Top level')
  if (state.type === 'create') {
    const parent = state.parentId ? foldersById.get(state.parentId) : undefined
    return (
      <BotFolderNameDialog
        open
        title={
          parent
            ? t('bots.folders.createChildTitle', 'New subfolder')
            : t('bots.folders.createTitle', 'New folder')
        }
        description={
          parent
            ? t('bots.folders.createChildDescription', 'Name a subfolder in {{name}}.', {
                name: parent.name
              })
            : t('bots.folders.createDescription', 'Name a folder for bots in the Bots sidebar.')
        }
        nameLabel={t('bots.folders.nameLabel', 'Folder name')}
        confirmLabel={t('bots.folders.createConfirm', 'Create folder')}
        initialName=""
        onOpenChange={(open) => {
          if (!open) {
            onClose()
          }
        }}
        onSubmit={(name) => {
          const current = useAppStore.getState().botSidebarView
          setView({
            folders: addBotSidebarFolder(current.folders, {
              id: newFolderId(),
              name,
              parentId: state.parentId
            })
          })
          if (state.parentId) {
            unfoldBotSidebarFolder(state.parentId)
          }
          onClose()
        }}
      />
    )
  }
  if (!target) {
    return null
  }
  if (state.type === 'rename') {
    return (
      <BotFolderNameDialog
        open
        title={t('bots.folders.renameTitle', 'Rename folder')}
        description={t('bots.folders.renameDescription', 'Choose a new name for {{name}}.', {
          name: target.name
        })}
        nameLabel={t('bots.folders.nameLabel', 'Folder name')}
        confirmLabel={t('bots.folders.renameConfirm', 'Save')}
        initialName={target.name}
        onOpenChange={(open) => {
          if (!open) {
            onClose()
          }
        }}
        onSubmit={(name) => {
          const current = useAppStore.getState().botSidebarView
          setView({ folders: renameBotSidebarFolder(current.folders, target.id, name) })
          onClose()
        }}
      />
    )
  }
  if (state.type === 'move') {
    const destinations = botFolderDestinations(
      listBotSidebarFolders(view.folders, target.id),
      rootName
    )
    return (
      <BotFolderMoveDialog
        open
        title={t('bots.folders.moveTitle', 'Move folder')}
        description={t('bots.folders.moveDescription', 'Choose where {{name}} goes.', {
          name: target.name
        })}
        destinations={destinations}
        value={target.parentId}
        confirmLabel={t('bots.folders.moveConfirm', 'Move')}
        onOpenChange={(open) => {
          if (!open) {
            onClose()
          }
        }}
        onMove={(parentId) => {
          const current = useAppStore.getState().botSidebarView
          if (canMoveBotSidebarFolder(current.folders, target.id, parentId)) {
            setView({ folders: moveBotSidebarFolder(current.folders, target.id, parentId) })
            if (parentId) {
              unfoldBotSidebarFolder(parentId)
            }
          }
          onClose()
        }}
      />
    )
  }
  const parentName = target.parentId
    ? (foldersById.get(target.parentId)?.name ?? rootName)
    : rootName
  return (
    <BotFolderRemoveDialog
      open
      folderName={target.name}
      parentName={parentName}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      onConfirm={() => {
        const current = useAppStore.getState().botSidebarView
        const next = removeBotSidebarFolder(current.folders, current.folderPlacements, target.id)
        setView({ folders: next.folders, folderPlacements: next.placements })
        const store = useAppStore.getState()
        const foldKey = getBotSidebarFolderGroupKey(target.id)
        if (store.collapsedGroups.has(foldKey)) {
          const collapsedGroups = new Set(store.collapsedGroups)
          collapsedGroups.delete(foldKey)
          store.setCollapsedGroups(collapsedGroups)
        }
        onClose()
      }}
    />
  )
}
