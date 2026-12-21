import type { BotFolderMirror } from '../../../../src/shared/bots/bot-folder-mirror'
import { botFolderId, recoverBotFolderParents } from '../../../../src/shared/bots/bot-folder-tree'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/host-bots-read'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeComputerEntry } from './home-computer-record'

/** A desktop's folder; its `keys` are Home's row keys. */
export type HomeBotFolder = BotFolderMirror['folders'][number] & { hostLabel: string }

/** What places bots in folders, for the Bots tab to work out only while it shows. */
export type HomeBotFolderSource = {
  /** Every route, before one is chosen per computer: each desktop names a server its own way. */
  routes: readonly HomeComputerEntry[]
  rows: readonly HomeBotRow[]
  hostNames: ReadonlyMap<string, string>
}

/** Every paired desktop's folders, in Home's computer order. A row goes where its own computer files it,
 *  else where the only other desktop does; two others that disagree leave it out of folders. */
export function homeBotFolders({ routes, rows, hostNames }: HomeBotFolderSource): HomeBotFolder[] {
  const computerOf = new Map(routes.map((route) => [route.key, route.installationId ?? route.key]))
  const own = new Map<string, HomeBotFolder>()
  const others = new Map<string, HomeBotFolder | null>()
  const folders: HomeBotFolder[] = []
  const links: [string, string][] = []
  const desktops = new Set<string>()
  for (const { key: routeKey, pairedHostId, executionHost, answer } of routes) {
    const desktop = computerOf.get(routeKey) ?? routeKey
    if (
      executionHost !== LOCAL_EXECUTION_HOST_ID ||
      answer.kind !== 'bots' ||
      !answer.folders ||
      desktops.has(desktop)
    ) {
      continue
    }
    desktops.add(desktop)
    const hostLabel = hostNames.get(pairedHostId) ?? ''
    for (const { id, name, folded, keys, icon, color, parentId } of answer.folders.folders) {
      const mappedId = `${pairedHostId}/${id}`
      const mappedParentId =
        typeof parentId === 'string' && parentId ? `${pairedHostId}/${parentId}` : undefined
      const folder: HomeBotFolder = {
        id: mappedId,
        name,
        folded,
        icon,
        color,
        keys: [],
        hostLabel,
        ...(mappedParentId && mappedParentId !== mappedId ? { parentId: mappedParentId } : {})
      }
      folders.push(folder)
      if (mappedParentId && mappedParentId !== mappedId) {
        links.push([mappedId, mappedParentId])
      }
      for (const key of keys) {
        const structuralChild = botFolderId(key)
        if (structuralChild !== undefined) {
          const mappedChild = `${pairedHostId}/${structuralChild}`
          if (mappedChild !== mappedId) {
            links.push([mappedChild, mappedId])
          }
          continue
        }
        const slash = key.lastIndexOf('/')
        if (slash === -1) {
          continue
        }
        const computer = computerOf.get(hostBotsKey(pairedHostId, key.slice(0, slash)))
        if (computer === undefined) {
          continue
        }
        const member = `${computer}${key.slice(slash)}`
        if (computer === desktop) {
          own.set(member, folder)
        } else {
          const held = others.get(member)
          others.set(member, held === undefined || held === folder ? folder : null)
        }
      }
    }
  }
  for (const row of rows) {
    if (row.kind !== 'shared') {
      const id = row.kind === 'bot' ? row.bot.id : row.group.id
      const member = `${computerOf.get(row.computerKey)}/${id}`
      const folder = own.get(member) ?? others.get(member)
      folder?.keys.push(row.key)
    }
  }
  const byId = new Map<string, HomeBotFolder>()
  for (const folder of folders) {
    const existing = byId.get(folder.id)
    if (!existing) {
      byId.set(folder.id, folder)
      continue
    }
    for (const key of folder.keys) {
      if (!existing.keys.includes(key)) {
        existing.keys.push(key)
      }
    }
  }
  const unique = [...byId.values()]
  const parents = recoverBotFolderParents(new Set(byId.keys()), links)
  const cleaned: HomeBotFolder[] = unique.map((folder) => {
    const parentId = parents.get(folder.id)
    const copy: HomeBotFolder = { ...folder }
    if (parentId === undefined) {
      delete copy.parentId
    } else {
      copy.parentId = parentId
    }
    return copy
  })
  const children = new Map<string, string[]>()
  for (const folder of cleaned) {
    if (!folder.parentId) {
      continue
    }
    const siblings = children.get(folder.parentId)
    if (siblings) {
      siblings.push(folder.id)
    } else {
      children.set(folder.parentId, [folder.id])
    }
  }
  const kept = new Map<string, boolean>()
  const keep = (id: string, visiting: Set<string>): boolean => {
    const known = kept.get(id)
    if (known !== undefined) {
      return known
    }
    if (visiting.has(id)) {
      return false
    }
    visiting.add(id)
    const folder = byId.get(id)
    const result =
      (folder?.keys.length ?? 0) > 0 ||
      (children.get(id) ?? []).some((child) => keep(child, visiting))
    visiting.delete(id)
    kept.set(id, result)
    return result
  }
  return cleaned.filter((folder) => keep(folder.id, new Set()))
}
