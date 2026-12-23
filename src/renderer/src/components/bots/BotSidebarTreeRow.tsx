import type { CSSProperties, ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import type { BotFolder, FolderRow } from './bot-sidebar-folders'

const maxIndentDepth = 7

type TreeBranch = {
  parentId: string
  depth: number
  rails: number[]
  continues: boolean
}

export function botSidebarTreeBranches<T extends { id: string; kind: 'bot' | 'group' }>({
  rows,
  byKey,
  depthById
}: {
  rows: readonly (T | FolderRow<T>)[]
  byKey: ReadonlyMap<string, BotFolder>
  depthById: ReadonlyMap<string, number>
}): ReadonlyMap<string, TreeBranch> {
  const lastChild = new Map<string, string>()
  for (const row of rows) {
    const parent = byKey.get(row.id)
    if (parent) {
      lastChild.set(parent.id, row.id)
    }
  }
  const branches = new Map<string, TreeBranch>()
  const continuing: boolean[] = []
  for (const row of rows) {
    const parent = byKey.get(row.id)
    if (!parent) {
      continue
    }
    const depth = Math.min(
      row.kind === 'folder' ? row.depth : (depthById.get(row.id) ?? 1),
      maxIndentDepth
    )
    const continues = lastChild.get(parent.id) !== row.id
    const rails: number[] = []
    for (let level = 1; level < depth; level++) {
      if (continuing[level]) {
        rails.push(level)
      }
    }
    continuing[depth] = continues
    branches.set(row.id, { parentId: parent.id, depth, rails, continues })
  }
  return branches
}

function railStyle(level: number): CSSProperties {
  return { insetInlineStart: `calc(11px + ${level - 1} * var(--bot-tree-indent))` }
}

export function BotSidebarTreeRow({
  branch,
  active,
  children
}: {
  branch: TreeBranch
  active: boolean
  children: ReactNode
}) {
  const { depth, rails, continues } = branch
  return (
    <div
      className="relative"
      data-bot-parent-folder={branch.parentId}
      style={{ paddingInlineStart: `calc(${depth} * var(--bot-tree-indent))` }}
    >
      <span aria-hidden className="pointer-events-none absolute inset-0">
        {rails.map((level) => (
          <span
            key={level}
            className="bot-sidebar-tree-rail absolute inset-y-0 border-s"
            style={railStyle(level)}
          />
        ))}
        {continues && (
          <span
            className="bot-sidebar-tree-rail absolute inset-y-0 border-s"
            style={railStyle(depth)}
          />
        )}
        <span
          className={cn(
            'bot-sidebar-tree-rail bot-sidebar-tree-elbow absolute top-0 h-5 rounded-es-md border-s border-b',
            active && 'bot-sidebar-tree-active'
          )}
          style={railStyle(depth)}
        />
      </span>
      {children}
    </div>
  )
}
