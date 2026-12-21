import type { ReactNode } from 'react'
import { botFolderIndent } from './BotFolderMenu'

export function wrapEntry(
  child: ReactNode,
  grouped:
    | {
        byKey: ReadonlyMap<string, { id: string }>
        depthById: ReadonlyMap<string, number>
      }
    | null
    | undefined,
  id: string
): ReactNode {
  const folder = grouped?.byKey.get(id)
  return folder ? (
    <div
      data-bot-parent-folder={folder.id}
      style={botFolderIndent(grouped?.depthById.get(id) ?? 0)}
    >
      {child}
    </div>
  ) : (
    child
  )
}
