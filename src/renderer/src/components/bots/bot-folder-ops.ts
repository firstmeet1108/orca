import {
  botFolderId,
  botFolderKey,
  recoverBotFolderParents
} from '../../../../shared/bots/bot-folder-tree'
import type { BotFolder, FolderLayout, FolderPlacement } from './bot-sidebar-folders'

export function indexBotFolders(folders: readonly BotFolder[]) {
  const byId = new Map<string, BotFolder>()
  for (const folder of folders) {
    if (!folder || typeof folder.id !== 'string' || !folder.id || byId.has(folder.id)) {
      continue
    }
    byId.set(folder.id, folder)
  }
  const unique = [...byId.values()]
  const links: [string, string][] = []
  for (const folder of unique) {
    for (const key of Array.isArray(folder.keys) ? folder.keys : []) {
      const child = botFolderId(key)
      if (child !== undefined && child !== folder.id && byId.has(child)) {
        links.push([child, folder.id])
      }
    }
  }
  const parents = recoverBotFolderParents(new Set(byId.keys()), links)
  const byKey = new Map<string, BotFolder>()
  const claimed = new Set<string>()
  for (const folder of unique) {
    for (const key of Array.isArray(folder.keys) ? folder.keys : []) {
      if (typeof key !== 'string' || !key || claimed.has(key)) {
        continue
      }
      const child = botFolderId(key)
      if (child !== undefined && (!byId.has(child) || parents.get(child) !== folder.id)) {
        continue
      }
      claimed.add(key)
      byKey.set(key, folder)
    }
  }
  const roots = unique.filter(
    (folder) => !parents.has(folder.id) && !byKey.has(botFolderKey(folder.id))
  )
  return { byId, byKey, roots }
}

export function botFolderPath(byKey: ReadonlyMap<string, BotFolder>, key: string): BotFolder[] {
  const path: BotFolder[] = []
  const seen = new Set<string>()
  let parent = byKey.get(key)
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id)
    path.push(parent)
    parent = byKey.get(botFolderKey(parent.id))
  }
  return path
}

export function unfoldFolderPath(layout: FolderLayout, key: string): FolderLayout {
  const path = botFolderPath(indexBotFolders(layout.folders).byKey, key)
  const folded = new Set(path.filter((folder) => folder.folded).map((folder) => folder.id))
  return folded.size
    ? {
        ...layout,
        folders: layout.folders.map((folder) =>
          folded.has(folder.id) ? { ...folder, folded: false } : folder
        )
      }
    : layout
}

export function createBotFolder(
  layout: FolderLayout,
  folder: BotFolder,
  parentId: string | null
): FolderLayout {
  if (parentId === null) {
    return { ...layout, folders: [folder, ...layout.folders] }
  }
  const parent = layout.folders.find(({ id }) => id === parentId)
  if (!parent) {
    return layout
  }
  return {
    ...layout,
    folders: [
      ...layout.folders.map((item) =>
        item === parent ? { ...item, keys: [...item.keys, botFolderKey(folder.id)] } : item
      ),
      folder
    ]
  }
}

export function deleteBotFolder(
  layout: FolderLayout,
  id: string,
  looseOrder: readonly string[] = []
): FolderLayout {
  const { byId, byKey, roots } = indexBotFolders(layout.folders)
  const folder = byId.get(id)
  if (!folder) {
    return layout
  }
  const key = botFolderKey(id)
  const promoted = folder.keys.filter((entry) => entry !== key)
  const parent = byKey.get(key)
  const folders = layout.folders.filter((item) => item !== folder)
  if (parent) {
    return {
      ...layout,
      folders: folders.map((item) => {
        if (item.id === parent.id) {
          const keys = item.keys.flatMap((entry) => (entry === key ? promoted : entry))
          return { ...item, keys: [...new Set(keys)] }
        }
        return item
      })
    }
  }
  const promotedRoot = layout.loose.length ? promoted : promoted.filter(isFolderKey)
  const order = rootOrder(
    layout,
    roots,
    layout.loose.length ? unplacedRootKeys(layout, byKey, looseOrder) : []
  )
  return withRootOrder(folders, [
    ...new Set(order.flatMap((entry) => (entry === key ? promotedRoot : entry)))
  ])
}

export function isFolderKey(key: string): boolean {
  return botFolderId(key) !== undefined
}

// The folder list owns relative folder order, including after a reorder in an older client.
export function readFolderSlots(roots: BotFolder[], order: string[]): string[] {
  const first = order.findIndex((key) => !isFolderKey(key))
  if (first === -1) {
    return []
  }
  const suffix = order.slice(first)
  let index = roots.length - suffix.filter(isFolderKey).length
  return suffix.flatMap((key) => {
    if (!isFolderKey(key)) {
      return [key]
    }
    const root = roots[index++]
    return root ? [botFolderKey(root.id)] : []
  })
}

function withRootOrder(folders: BotFolder[], order: string[]): FolderLayout {
  const rootKeys = order.filter(isFolderKey)
  const byKey = new Map(folders.map((folder) => [botFolderKey(folder.id), folder]))
  const roots: BotFolder[] = []
  const seen = new Set<BotFolder>()
  for (const key of rootKeys) {
    const folder = byKey.get(key)
    if (folder && !seen.has(folder)) {
      seen.add(folder)
      roots.push(folder)
    }
  }
  const rootSet = new Set(roots)
  const first = order.findIndex((key) => !isFolderKey(key))
  return {
    folders: [
      ...roots,
      ...folders.filter((folder) => !rootSet.has(folder) && !roots.includes(folder))
    ],
    loose: first === -1 ? [] : order.slice(first)
  }
}

export function rootOrder(
  layout: FolderLayout,
  roots: readonly BotFolder[],
  unplaced: readonly string[] = []
): string[] {
  const leading = Math.max(0, roots.length - layout.loose.filter(isFolderKey).length)
  return [
    ...roots.slice(0, leading).map((folder) => botFolderKey(folder.id)),
    ...unplaced,
    ...layout.loose
  ]
}

export function unplacedRootKeys(
  layout: FolderLayout,
  byKey: ReadonlyMap<string, BotFolder>,
  looseOrder: readonly string[]
): string[] {
  const known = new Set(layout.loose)
  return looseOrder.filter((key) => !isFolderKey(key) && !known.has(key) && !byKey.has(key))
}

// Only explicit moves remove keys. A missing entry may be filtered or on an offline host.
export function moveToFolder(
  layout: FolderLayout,
  keys: readonly string[],
  place: FolderPlacement,
  looseOrder: readonly string[] = []
): FolderLayout {
  const { byId, byKey, roots } = indexBotFolders(layout.folders)
  const dest = place.folder === null ? null : byId.get(place.folder)
  if (dest === undefined || (!layout.folders.length && !layout.loose.length)) {
    return layout
  }
  const ancestors = dest ? botFolderPath(byKey, botFolderKey(dest.id)) : []
  const blocked = new Set(dest ? [dest.id, ...ancestors.map(({ id }) => id)] : [])
  const anchor = place.relativeTo
  const hasFolder = keys.some(isFolderKey)
  const moving = new Set<string>()
  for (const key of keys) {
    if (typeof key !== 'string' || !key) {
      continue
    }
    const id = botFolderId(key)
    if (id !== undefined && (!byId.has(id) || blocked.has(id))) {
      return layout
    }
    if (anchor !== undefined || (dest ? byKey.get(key) !== dest : byKey.has(key))) {
      moving.add(key)
    }
  }
  if (!moving.size || (anchor !== undefined && moving.has(anchor))) {
    return layout
  }
  const remove = (items: string[]): string[] => items.filter((k) => !moving.has(k))
  // Removing membership alone must not switch future top-level drags from host to device order.
  if (!hasFolder && !dest && !anchor && !layout.loose.length) {
    return {
      ...layout,
      folders: layout.folders.map((f) => ({ ...f, keys: remove(f.keys) }))
    }
  }
  // Include hidden rows on the first manual drag, but don't pin host order for a no-op.
  const unplaced = unplacedRootKeys(layout, byKey, looseOrder)
  // Moving a folder to the top level alone must not switch manual bot order to device order.
  const keepHostOrder = !dest && !anchor && hasFolder && !layout.loose.length
  const before = dest?.keys ?? rootOrder(layout, roots, keepHostOrder ? [] : unplaced)
  const next = remove(before)
  const index = anchor ? next.indexOf(anchor) : -1
  // A different window may have moved the anchor or deleted the dragged folder.
  if (anchor !== undefined && index === -1) {
    return layout
  }
  next.splice(anchor !== undefined ? index + Number(!!place.after) : next.length, 0, ...moving)
  if (before.length === next.length && before.every((key, i) => key === next[i])) {
    return layout
  }
  const folders = layout.folders.map((f) => ({
    ...f,
    keys: dest === f ? next : remove(f.keys)
  }))
  if (dest) {
    const order = rootOrder(layout, roots, layout.loose.some(isFolderKey) ? unplaced : [])
    return withRootOrder(folders, remove(order))
  }
  return withRootOrder(folders, keepHostOrder ? next.filter(isFolderKey) : next)
}

export function reorderFolder(
  layout: FolderLayout,
  id: string,
  target: string,
  after: boolean,
  manualOrder?: readonly string[]
): FolderLayout {
  const { byKey, roots } = indexBotFolders(layout.folders)
  const parent = byKey.get(id)
  if (byKey.get(target) !== parent) {
    return layout
  }
  if (parent) {
    return moveToFolder(layout, [id], { folder: parent.id, relativeTo: target, after })
  }
  if (manualOrder && (layout.loose.length || !isFolderKey(target))) {
    return moveToFolder(layout, [id], { folder: null, relativeTo: target, after }, manualOrder)
  }
  const from = roots.findIndex((folder) => botFolderKey(folder.id) === id)
  const to = roots.findIndex((folder) => botFolderKey(folder.id) === target)
  if (from === -1 || to === -1 || from === to) {
    return layout
  }
  const index = to - Number(from < to) + Number(after)
  if (from === index) {
    return layout
  }
  roots.splice(index, 0, ...roots.splice(from, 1))
  return {
    folders: [...roots, ...layout.folders.filter((folder) => byKey.has(botFolderKey(folder.id)))],
    loose: readFolderSlots(roots, layout.loose)
  }
}
