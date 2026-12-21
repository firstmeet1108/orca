import { normalizeRepoBadgeColor } from '../repository/appearance/repo-badge-color'
import {
  sanitizeRepoIcon,
  sanitizeRepoMonogramText,
  type RepoIcon
} from '../repository/appearance/repo-icon'
import { botFolderId, recoverBotFolderParents } from './bot-folder-tree'

type FolderIcon = Extract<RepoIcon, { type: 'lucide' | 'emoji' | 'letters' }>
type Folder = {
  id: string
  name: string
  folded: boolean
  keys: string[]
  icon?: FolderIcon
  color?: string
  parentId?: string
}
export type BotFolderMirror = { folders: Folder[] }

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

const atMost = (value: unknown, length: number): string | undefined =>
  typeof value === 'string' && value.length <= length ? value : undefined

function readIcon(raw: unknown, pictureName?: string): FolderIcon | undefined {
  const value: Record<string, unknown> =
    typeof raw === 'string' ? { type: 'lucide', name: raw } : Object(raw)
  if (value.type === 'image') {
    const text = sanitizeRepoMonogramText(pictureName?.toUpperCase())
    return text ? { type: 'letters', text } : undefined
  }
  const icon = sanitizeRepoIcon({
    type: value.type,
    name: atMost(value.name, 40),
    emoji: atMost(value.emoji, 16),
    text: atMost(value.text, 32)
  })
  return icon && icon.type !== 'image' ? icon : undefined
}

export function normalizeBotFolderMirror(raw: unknown): BotFolderMirror {
  return readMirror(raw, false)
}

/** Only the desktop writer turns an uploaded picture into its folder's initials. */
function readMirror(raw: unknown, pictureInitials: boolean): BotFolderMirror {
  if (!raw || typeof raw !== 'object' || !('folders' in raw) || !Array.isArray(raw.folders)) {
    return { folders: [] }
  }
  const candidates: {
    id: string
    name: string
    folded: boolean
    keys: unknown[]
    icon: unknown
    color: unknown
    parentId: unknown
  }[] = []
  const ids = new Set<string>()
  for (const folder of raw.folders) {
    if (candidates.length >= 100) {
      break
    }
    if (!folder || typeof folder !== 'object') {
      continue
    }
    const { id, name, folded, keys, icon, color, parentId } = folder as Record<string, unknown>
    if (!validId(id) || ids.has(id) || typeof name !== 'string' || !name.trim()) {
      continue
    }
    ids.add(id)
    candidates.push({
      id,
      name,
      folded: folded === true,
      keys: Array.isArray(keys) ? keys : [],
      icon,
      color,
      parentId
    })
  }
  const links: [string, string][] = []
  const explicit = new Set<string>()
  for (const { id, parentId } of candidates) {
    if (typeof parentId === 'string' && parentId !== id && ids.has(parentId)) {
      links.push([id, parentId])
      explicit.add(id)
    }
  }
  for (const { id, keys } of candidates) {
    for (const key of keys) {
      if (typeof key !== 'string') {
        continue
      }
      const child = botFolderId(key)
      if (child !== undefined && child !== id && ids.has(child) && !explicit.has(child)) {
        links.push([child, id])
      }
    }
  }
  const parents = recoverBotFolderParents(ids, links)
  const claimed = new Set<string>()
  const folders: Folder[] = []
  for (const { id, name, folded, keys, icon: rawIcon, color: rawColor } of candidates) {
    const members: string[] = []
    for (const key of keys) {
      if (claimed.size >= 2000) {
        break
      }
      if (!validId(key) || claimed.has(key)) {
        continue
      }
      const child = botFolderId(key)
      if (child !== undefined && ids.has(child)) {
        continue
      }
      claimed.add(key)
      members.push(key)
    }
    const label = Array.from(name.trim().slice(0, 200)).slice(0, 100).join('')
    const icon = readIcon(rawIcon, pictureInitials ? label : undefined)
    const color = normalizeRepoBadgeColor(atMost(rawColor, 7))
    const parentId = parents.get(id)
    folders.push({
      id,
      name: label,
      folded: folded === true,
      keys: members,
      ...(icon && { icon }),
      ...(color && { color }),
      ...(parentId !== undefined && { parentId })
    })
  }
  return { folders }
}

export function botFolderMirrorOf(layout: {
  folders: readonly (Omit<Folder, 'keys' | 'icon'> & {
    keys: readonly string[]
    icon?: string | RepoIcon
  })[]
}): BotFolderMirror {
  return readMirror(layout, true)
}

export function arrangeByFolders<T>(
  rows: readonly T[],
  mirror: BotFolderMirror | undefined,
  keyOf: (row: T) => string | null
): { loose: T[]; folders: (Omit<Folder, 'keys'> & { rows: T[] })[] } {
  const loose: T[] = []
  const destinations = new Map<string, T[]>()
  const folders = (mirror?.folders ?? []).map(({ keys, ...folder }) => {
    const members: T[] = []
    for (const key of keys) {
      destinations.set(key, members)
    }
    return { ...folder, rows: members }
  })
  for (const row of rows) {
    const key = keyOf(row)
    const bucket = key === null ? loose : (destinations.get(key) ?? loose)
    bucket.push(row)
  }
  return { loose, folders: folders.filter((folder) => folder.rows.length > 0) }
}

export type BotFolderTree<T> = Omit<Folder, 'keys' | 'parentId'> & {
  parentId?: string
  rows: T[]
  allRows: T[]
  children: BotFolderTree<T>[]
  depth: number
}

/** Like arrangeByFolders, but keeps each folder's children and whole-subtree rows. */
export function arrangeByFoldersTree<T>(
  rows: readonly T[],
  mirror: BotFolderMirror | undefined,
  keyOf: (row: T) => string | null
): { loose: T[]; folders: BotFolderTree<T>[]; allFolders: BotFolderTree<T>[] } {
  const byId = new Map<string, Folder>()
  for (const folder of mirror?.folders ?? []) {
    if (validId(folder.id) && !byId.has(folder.id)) {
      byId.set(folder.id, folder)
    }
  }
  const links: [string, string][] = []
  for (const folder of byId.values()) {
    const parentId = folder.parentId
    if (typeof parentId === 'string' && parentId !== folder.id && byId.has(parentId)) {
      links.push([folder.id, parentId])
    }
  }
  const parents = recoverBotFolderParents(new Set(byId.keys()), links)
  const claimed = new Map<string, string>()
  for (const folder of byId.values()) {
    for (const key of folder.keys) {
      if (!validId(key) || claimed.has(key)) {
        continue
      }
      const child = botFolderId(key)
      if (child !== undefined && byId.has(child)) {
        continue
      }
      claimed.set(key, folder.id)
    }
  }
  const loose: T[] = []
  const direct = new Map<string, T[]>()
  for (const folder of byId.values()) {
    direct.set(folder.id, [])
  }
  for (const row of rows) {
    const key = keyOf(row)
    const folderId = key === null ? undefined : claimed.get(key)
    if (folderId === undefined) {
      loose.push(row)
    } else {
      direct.get(folderId)?.push(row)
    }
  }
  const nodes = new Map<string, BotFolderTree<T>>()
  for (const folder of byId.values()) {
    const { keys: _keys, parentId: _parentId, ...rest } = folder
    const parentId = parents.get(folder.id)
    nodes.set(folder.id, {
      ...rest,
      ...(parentId !== undefined && { parentId }),
      rows: direct.get(folder.id) ?? [],
      allRows: [],
      children: [],
      depth: 0
    })
  }
  const roots: BotFolderTree<T>[] = []
  for (const folder of byId.values()) {
    const node = nodes.get(folder.id)
    if (!node) {
      continue
    }
    const parentId = parents.get(folder.id)
    const parent = parentId === undefined ? undefined : nodes.get(parentId)
    if (parent) {
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  }
  const visited = new Set<string>()
  const retain = (node: BotFolderTree<T>, depth: number): BotFolderTree<T> | null => {
    if (visited.has(node.id)) {
      return null
    }
    visited.add(node.id)
    node.depth = depth
    node.children = node.children.flatMap((child) => {
      const kept = retain(child, depth + 1)
      return kept ? [kept] : []
    })
    node.allRows = [...node.rows, ...node.children.flatMap((child) => child.allRows)]
    return node.allRows.length > 0 ? node : null
  }
  const folders = roots.flatMap((root) => {
    const kept = retain(root, 0)
    return kept ? [kept] : []
  })
  const allFolders: BotFolderTree<T>[] = []
  const flatten = (node: BotFolderTree<T>): void => {
    allFolders.push(node)
    node.children.forEach(flatten)
  }
  folders.forEach(flatten)
  return { loose, folders, allFolders }
}
