import { useLayoutEffect, type RefObject } from 'react'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { botFolderId, botFolderKey } from '../../../../shared/bots/bot-folder-tree'
import { saveFolders } from './bot-folder-storage'
import {
  botFolderPath,
  indexBotFolders,
  moveToFolder,
  reorderFolder,
  type BotFolder,
  type FolderLayout,
  type FolderPlacement
} from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

export type FolderDrag = {
  layout: FolderLayout
  savedEntries: readonly Entry[]
  selectedEntries: readonly Entry[]
  clearSelection: () => void
}

const rowSelector = '[data-bot-folder],[data-bot-sidebar-entry]'

function rowKey(row: HTMLElement): string | undefined {
  return row.dataset.botFolder ? botFolderKey(row.dataset.botFolder) : row.dataset.botSidebarEntry
}

function targetAt(
  list: HTMLElement,
  point: PointerEvent,
  dragId: string,
  manual: boolean,
  byKey: ReadonlyMap<string, BotFolder>,
  keys: readonly string[]
): { element: HTMLElement; place: FolderPlacement } | null {
  const el = document.elementFromPoint(point.clientX, point.clientY)
  const rootTarget = el?.closest<HTMLElement>(
    '[data-sidebar-section-header="bots"],[data-bot-no-folder]'
  )
  const draggedFolder = botFolderId(dragId)
  if (rootTarget && keys.some((key) => byKey.has(key) || botFolderId(key) !== undefined)) {
    return { element: rootTarget, place: { folder: null } }
  }
  let element = el?.closest<HTMLElement>(rowSelector)
  if (!element || !list.contains(element)) {
    return null
  }
  let relativeTo = rowKey(element)
  if (!relativeTo || keys.includes(relativeTo)) {
    return null
  }
  const folder = botFolderId(relativeTo)
  const header = folder ? element.querySelector<HTMLElement>('[data-bot-folder-header]') : null
  const rect = (header ?? element).getBoundingClientRect()
  const fraction = (point.clientY - rect.top) / rect.height
  const center = fraction >= 0.25 && fraction <= 0.75
  const path = botFolderPath(byKey, relativeTo)
  if (draggedFolder && path.some(({ id }) => id === draggedFolder)) {
    return null
  }
  const parent = path[0]?.id ?? null
  if (folder && (center || fraction > 1 || (!manual && !draggedFolder))) {
    return { element, place: { folder } }
  }
  if (!manual && !folder) {
    if (parent === null) {
      return null
    }
    element =
      list.querySelector<HTMLElement>(`[data-bot-folder="${CSS.escape(parent)}"]`) ?? element
    if (!draggedFolder) {
      return { element, place: { folder: parent } }
    }
    relativeTo = botFolderKey(parent)
  }
  const after = fraction > 0.5
  const targetFolder = botFolderId(relativeTo)
  if (targetFolder && after) {
    const rows = list.querySelectorAll<HTMLElement>(rowSelector)
    // An after marker belongs below the folder's visible subtree.
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index]!
      const key = rowKey(row)
      if (key && botFolderPath(byKey, key).some(({ id }) => id === targetFolder)) {
        element = row
        break
      }
    }
  }
  return {
    element,
    place: { folder: byKey.get(relativeTo)?.id ?? null, relativeTo, after }
  }
}

export function useBotFolderDrag(
  listRef: RefObject<HTMLDivElement | null>,
  id: string | null,
  sessionRef: RefObject<DragPointerSession | null>,
  manual: boolean,
  layout: FolderLayout | undefined,
  keys: readonly string[]
) {
  useLayoutEffect(() => {
    const list = listRef.current
    const session = sessionRef.current
    if (!list || !id || !session || !layout) {
      return
    }
    const { byKey } = indexBotFolders(layout.folders)
    let marked: HTMLElement | undefined
    let pointer: PointerEvent | null = null
    let frame: number | undefined
    function scheduleDraw() {
      if (frame === undefined) {
        frame = requestAnimationFrame(draw)
      }
    }
    function draw() {
      frame = undefined
      if (!list || !id || !pointer) {
        return
      }
      const target = targetAt(list, pointer, id, manual, byKey, keys)
      const after = target?.place.after
      const position = after === undefined ? 'inside' : after ? 'after' : 'before'
      if (marked && marked === target?.element && marked.dataset.botFolderDrop === position) {
        return
      }
      marked?.removeAttribute('data-bot-folder-drop')
      marked = target?.element
      if (target) {
        target.element.dataset.botFolderDrop = position
      }
    }
    function move(event: PointerEvent) {
      if (session && matchesDragPointerMove(session, event)) {
        pointer = event
        scheduleDraw()
      }
    }
    function release(event: PointerEvent) {
      if (session && matchesDragPointerEnd(session, event)) {
        if (frame !== undefined) {
          cancelAnimationFrame(frame)
        }
        pointer = event
        draw()
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', release, true)
    list.addEventListener('scroll', scheduleDraw)
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
      }
      marked?.removeAttribute('data-bot-folder-drop')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release, true)
      list.removeEventListener('scroll', scheduleDraw)
    }
  }, [id, listRef, manual, sessionRef, layout, keys])
}

export function dropInBotFolders(
  event: PointerEvent,
  id: string,
  list: HTMLElement | null,
  drag: FolderDrag,
  keys: readonly string[],
  manual: boolean
): void {
  if (!list) {
    return
  }
  const { byKey } = indexBotFolders(drag.layout.folders)
  const target = targetAt(list, event, id, manual, byKey, keys)
  if (!target) {
    return
  }
  const folderDrag = botFolderId(id) !== undefined
  const savedIds = drag.savedEntries.map((entry) => entry.id)
  void saveFolders((layout) => {
    const currentByKey = indexBotFolders(layout.folders).byKey
    const current = targetAt(list, event, id, manual, currentByKey, keys)
    if (!current) {
      return layout
    }
    const place = current.place
    const currentParent = folderDrag ? (currentByKey.get(id)?.id ?? null) : null
    if (!manual && folderDrag && place.relativeTo && place.folder === currentParent) {
      return reorderFolder(layout, id, place.relativeTo, place.after === true)
    }
    const looseOrder = !manual && folderDrag && place.folder === null ? [] : savedIds
    return moveToFolder(layout, keys, place, looseOrder)
  }).then((saved) => {
    if (saved && !folderDrag) {
      drag.clearSelection()
    }
  })
}
