import { translate } from '@/i18n/i18n'
import { sanitizeRepoIcon, type RepoIcon } from '../../../../shared/repository/appearance/repo-icon'
import { normalizeRepoBadgeColor } from '../../../../shared/repository/appearance/repo-badge-color'
import {
  botFolderId,
  botFolderKey,
  recoverBotFolderParents
} from '../../../../shared/bots/bot-folder-tree'
import {
  indexBotFolders,
  isFolderKey,
  readFolderSlots,
  rootOrder,
  unplacedRootKeys
} from './bot-folder-ops'

export {
  botFolderPath,
  createBotFolder,
  deleteBotFolder,
  indexBotFolders,
  moveToFolder,
  reorderFolder,
  unfoldFolderPath
} from './bot-folder-ops'

export type FolderIcon = string | Exclude<RepoIcon, { type: 'lucide' }>

function readIcon(raw: unknown): FolderIcon {
  if (typeof raw === 'string') {
    return raw
  }
  const icon = sanitizeRepoIcon(raw)
  if (!icon || (icon.type === 'image' && icon.source !== 'upload')) {
    return 'Layers'
  }
  return icon.type === 'lucide' ? icon.name : icon
}

export type BotFolder = {
  id: string
  name: string
  icon: FolderIcon
  color?: string
  folded: boolean
  // Child folder keys share this order with direct bot and group keys.
  keys: string[]
}
// loose stores the manual order starting at the first ungrouped entry. Older writers retain unknown row keys.
export type FolderLayout = { folders: BotFolder[]; loose: string[] }
export type FolderPlacement = { folder: string | null; relativeTo?: string; after?: boolean }

export function folderNameKey(name: string): string {
  return name.trim().normalize('NFKC').toLowerCase()
}

export function readFolderLayout(raw: string | null): FolderLayout {
  if (!raw) {
    return { folders: [], loose: [] }
  }
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { folders: [], loose: [] }
  }
  const value = parsed as { folders?: unknown; loose?: unknown }
  const claimed = new Set<string>()
  const ids = new Set<string>()
  const links: [string, string][] = []
  const folders: BotFolder[] = []
  for (const item of Array.isArray(value.folders) ? value.folders : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    const { id, name, icon, color, folded, keys } = item as Record<string, unknown>
    if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' || !name.trim()) {
      throw new Error(translate('bots.folders.invalid', 'Invalid bot folder'))
    }
    ids.add(id)
    const candidates = (Array.isArray(keys) ? keys : []).filter(
      (key): key is string => typeof key === 'string' && !!key
    )
    for (const key of candidates) {
      const child = botFolderId(key)
      if (child !== undefined) {
        links.push([child, id])
      }
    }
    folders.push({
      id,
      name,
      icon: readIcon(icon),
      color: normalizeRepoBadgeColor(color) ?? undefined,
      folded: folded === true,
      keys: candidates
    })
  }
  const parents = recoverBotFolderParents(ids, links)
  const claim = (key: string): boolean => {
    if (typeof key !== 'string' || !key || claimed.has(key)) {
      return false
    }
    claimed.add(key)
    return true
  }
  for (const folder of folders) {
    folder.keys = folder.keys.filter((key) => {
      const child = botFolderId(key)
      return (child === undefined || parents.get(child) === folder.id) && claim(key)
    })
  }
  const roots = folders.filter((folder) => !parents.has(folder.id))
  const loose = (Array.isArray(value.loose) ? value.loose : []).filter((key): key is string => {
    if (typeof key !== 'string') {
      return false
    }
    const id = botFolderId(key)
    return (id === undefined || (ids.has(id) && !parents.has(id))) && claim(key)
  })
  return { folders, loose: readFolderSlots(roots, loose) }
}

export function listBotFolders(layout: FolderLayout) {
  const { byId, byKey, roots } = indexBotFolders(layout.folders)
  const stack: { folder: BotFolder; depth: number; parentId?: string }[] = roots
    .map((folder) => ({ folder, depth: 0 }))
    .toReversed()
  const ordered: typeof stack = []
  const seen = new Set<string>()
  while (stack.length) {
    const current = stack.pop()!
    if (seen.has(current.folder.id)) {
      continue
    }
    seen.add(current.folder.id)
    ordered.push(current)
    const { folder, depth } = current
    for (const key of folder.keys.toReversed()) {
      const id = botFolderId(key)
      const child = id !== undefined && byKey.get(key)?.id === folder.id ? byId.get(id) : undefined
      if (child && !seen.has(child.id)) {
        stack.push({ folder: child, depth: depth + 1, parentId: folder.id })
      }
    }
  }
  return ordered
}

export type FolderRow<T> = {
  kind: 'folder'
  id: string
  folder: BotFolder
  members: T[]
  depth: number
  siblings: readonly string[]
  hasChildren: boolean
}

export function arrangeFolders<T extends { id: string }>(
  entries: readonly T[],
  layout: FolderLayout,
  manual: boolean
) {
  const { byId, byKey, roots } = indexBotFolders(layout.folders)
  const byEntryId = new Map(entries.map((entry) => [entry.id, entry]))
  const buckets = new Map<string | null, string[]>()
  for (const entry of entries) {
    const id = byKey.get(entry.id)?.id ?? null
    const bucket = buckets.get(id)
    if (bucket) {
      bucket.push(entry.id)
    } else {
      buckets.set(id, [entry.id])
    }
  }
  const loose = buckets.get(null) ?? []
  const rootCandidates = manual
    ? rootOrder(layout, roots, unplacedRootKeys(layout, byKey, loose))
    : [...roots.map((folder) => botFolderKey(folder.id)), ...loose]
  const rootIds = rootCandidates.filter((key) => {
    const folderId = botFolderId(key)
    if (folderId !== undefined) {
      return byId.has(folderId) && !byKey.has(key)
    }
    return byEntryId.has(key) && !byKey.has(key)
  })
  const visible: T[] = []
  const all: T[] = []
  const rows: (T | FolderRow<T>)[] = []
  const depthById = new Map<string, number>()
  const seenFolders = new Set<string>()
  const seenEntries = new Set<string>()
  const pushEntry = (entry: T, depth: number, shown: boolean): void => {
    if (seenEntries.has(entry.id)) {
      return
    }
    seenEntries.add(entry.id)
    all.push(entry)
    if (shown) {
      depthById.set(entry.id, depth)
      visible.push(entry)
      rows.push(entry)
    }
  }
  const visitFolder = (
    folder: BotFolder,
    depth: number,
    siblings: readonly string[],
    shown: boolean
  ): void => {
    if (seenFolders.has(folder.id)) {
      return
    }
    seenFolders.add(folder.id)
    const key = botFolderKey(folder.id)
    const direct = buckets.get(folder.id) ?? []
    const children = folder.keys.filter((entry) => {
      const childId = botFolderId(entry)
      return (
        childId !== undefined &&
        byKey.get(entry)?.id === folder.id &&
        byId.has(childId) &&
        !seenFolders.has(childId)
      )
    })
    const ids: string[] = []
    if (manual) {
      const added = new Set<string>()
      for (const entry of folder.keys) {
        if (isFolderKey(entry)) {
          if (children.includes(entry)) {
            ids.push(entry)
            added.add(entry)
          }
          continue
        }
        if (byKey.get(entry)?.id === folder.id && byEntryId.has(entry) && !added.has(entry)) {
          ids.push(entry)
          added.add(entry)
        }
      }
      for (const entry of direct) {
        if (!added.has(entry)) {
          ids.push(entry)
          added.add(entry)
        }
      }
    } else {
      ids.push(...children, ...direct)
    }
    const row: FolderRow<T> | undefined = shown
      ? {
          kind: 'folder',
          id: key,
          folder,
          members: [],
          depth,
          siblings,
          hasChildren: children.length > 0
        }
      : undefined
    const start = all.length
    if (row) {
      rows.push(row)
    }
    const childShown = shown && !folder.folded
    const childSiblings = manual ? ids : ids.filter(isFolderKey)
    for (const entry of ids) {
      const childId = botFolderId(entry)
      if (childId !== undefined) {
        const child = byId.get(childId)
        if (child && byKey.get(entry)?.id === folder.id) {
          visitFolder(child, depth + 1, childSiblings, childShown)
        }
        continue
      }
      const item = byEntryId.get(entry)
      if (item && byKey.get(entry)?.id === folder.id) {
        pushEntry(item, depth + 1, childShown)
      }
    }
    if (row) {
      row.members = all.slice(start)
    }
  }
  const rootSiblings = manual ? rootIds : rootIds.filter(isFolderKey)
  for (const id of rootIds) {
    const folderId = botFolderId(id)
    if (folderId !== undefined) {
      const folder = byId.get(folderId)
      if (folder) {
        visitFolder(folder, 0, rootSiblings, true)
      }
      continue
    }
    const entry = byEntryId.get(id)
    if (entry && !byKey.has(id)) {
      pushEntry(entry, 0, true)
    }
  }
  return { rows, visible, all, byKey, depthById }
}
