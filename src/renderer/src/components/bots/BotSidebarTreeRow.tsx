import { useMemo, type CSSProperties, type ReactNode } from 'react'
import { FolderMinus } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { botFolderId, botFolderKey } from '../../../../shared/bots/bot-folder-tree'
import { botFolderPath, type BotFolder, type FolderRow } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

const maxIndentDepth = 7

type TreeBranch = {
  parentId: string
  depth: number
  rails: number[]
  continues: boolean
}

type TreeRows = {
  rows: readonly (Entry | FolderRow<Entry>)[]
  byKey: ReadonlyMap<string, BotFolder>
  depthById: ReadonlyMap<string, number>
}

export function useBotSidebarTree(
  grouped: TreeRows | null,
  entries: readonly Entry[],
  isActive: (entry: Entry) => boolean
) {
  const branches = useMemo(() => grouped && botSidebarTreeBranches(grouped), [grouped])
  const activeEntryId = grouped ? entries.find(isActive)?.id : undefined
  const activePath = new Set(
    grouped && activeEntryId
      ? [
          activeEntryId,
          ...botFolderPath(grouped.byKey, activeEntryId).map(({ id }) => botFolderKey(id))
        ]
      : []
  )
  return {
    activeEntryId,
    activePath,
    wrap: (id: string, row: ReactNode) => {
      const branch = branches?.get(id)
      return branch ? (
        <BotSidebarTreeRow branch={branch} active={activePath.has(id)}>
          {row}
        </BotSidebarTreeRow>
      ) : (
        row
      )
    }
  }
}

function botSidebarTreeBranches({ rows, byKey, depthById }: TreeRows) {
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

function BotSidebarTreeRow({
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

export function BotSidebarTreeDropTarget({ draggingId }: { draggingId: string | null }) {
  const t = useTranslate()
  return (
    <div
      data-bot-no-folder=""
      className="sticky bottom-0 z-10 flex h-8 shrink-0 items-center justify-center gap-2 rounded-md border border-dashed border-worktree-sidebar-border bg-worktree-sidebar text-sm text-worktree-sidebar-foreground"
    >
      <FolderMinus className="size-4" />
      {botFolderId(draggingId ?? '') === undefined
        ? t('bots.folders.none', 'No folder')
        : t('bots.folders.toTop', 'Move to top level')}
    </div>
  )
}
