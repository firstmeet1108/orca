export const botFolderKey = (id: string): string => `folder:${id}`

export function botFolderId(key: string): string | undefined {
  return key.startsWith('folder:') ? key.slice('folder:'.length) : undefined
}

export function recoverBotFolderParents(
  ids: ReadonlySet<string>,
  links: Iterable<readonly [child: string, parent: string]>
): Map<string, string> {
  const parents = new Map<string, string>()
  for (const [child, parent] of links) {
    if (!ids.has(child) || !ids.has(parent) || parents.has(child)) {
      continue
    }
    let ancestor: string | undefined = parent
    while (ancestor !== undefined && ancestor !== child) {
      ancestor = parents.get(ancestor)
    }
    if (ancestor === undefined) {
      parents.set(child, parent)
    }
  }
  return parents
}
