import { useContext, useId, useRef, type PointerEventHandler } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Ellipsis,
  Folder,
  Palette,
  Pencil,
  Plus,
  Trash2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  ContextMenuItem,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useFolderAttention, type FolderReview } from './bot-folder-attention'
import { saveFolders } from './bot-folder-storage'
import { reorderFolder, type FolderRow } from './bot-sidebar-folders'
import { cn } from '@/lib/class-names'
import { FolderMenuContext, FolderGlyph, MoveToBotFolder } from './BotFolderMenu'
import { BOT_SIDEBAR_ROW_CLASS_NAME } from './BotSidebarRow'
import { BotSidebarAvatar } from './BotSidebarAvatar'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

function FolderActions({ row, context = false }: { row: FolderRow<Entry>; context?: boolean }) {
  const t = useTranslate()
  const menu = useContext(FolderMenuContext)
  if (!menu) {
    return null
  }
  const { folder } = row
  const { manualOrder, edit } = menu
  const index = row.siblings.indexOf(row.id)
  const shift = (step: number) => {
    const target = row.siblings[index + step]
    if (target) {
      void saveFolders((l) => reorderFolder(l, row.id, target, step > 0, manualOrder))
    }
  }
  const Item = context ? ContextMenuItem : DropdownMenuItem
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <>
      <Item onSelect={() => edit({ kind: 'add', folder })}>
        <Plus />
        {t('bots.folders.add', 'Add bots or group chats')}
      </Item>
      <Item onSelect={() => edit({ kind: 'new', parentId: folder.id, keys: [] })}>
        <Plus />
        {t('bots.folders.newChild', 'New subfolder')}
      </Item>
      <Item onSelect={() => edit({ kind: 'icon', folder })}>
        <Palette />
        {t('bots.folders.icon', 'Change icon')}
      </Item>
      <Item onSelect={() => edit({ kind: 'rename', folder })}>
        <Pencil />
        {t('bots.folders.rename', 'Rename folder')}
      </Item>
      <Separator />
      <MoveToBotFolder keys={[row.id]} folder={folder} context={context} />
      <Item disabled={index <= 0} onSelect={() => shift(-1)}>
        <ArrowUp />
        {t('bots.folders.up', 'Move up')}
      </Item>
      <Item disabled={index === row.siblings.length - 1} onSelect={() => shift(1)}>
        <ArrowDown />
        {t('bots.folders.down', 'Move down')}
      </Item>
      <Separator />
      <Item variant="destructive" onSelect={() => edit({ kind: 'delete', folder })}>
        <Trash2 />
        {t('bots.folders.delete', 'Delete folder')}
      </Item>
    </>
  )
}

function FolderSize({
  id,
  count,
  total,
  root
}: {
  id: string
  count: number
  total: number
  root: boolean
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const size = t('bots.folders.size', '{{count}} bots', {
    count,
    defaultValue_one: '{{count}} bot'
  })
  const items =
    total === count
      ? ''
      : t('bots.folders.items', '{{count}} items', {
          count: total,
          defaultValue_one: '{{count}} item'
        })
  const label = items ? `${size} · ${items}` : size
  return (
    <span
      className={cn(
        'min-w-5 shrink-0 rounded-md border px-1 text-center text-2xs leading-4 text-muted-foreground tabular-nums',
        root ? 'border-transparent bg-worktree-sidebar' : 'border-worktree-sidebar-border'
      )}
      title={label}
      data-bot-folder-bot-count={count}
    >
      <span aria-hidden>{count.toLocaleString(locale)}</span>
      <span id={id} className="sr-only">
        {label}
      </span>
    </span>
  )
}

function FolderAttention({
  members,
  permissions,
  onReview
}: {
  members: Entry[]
  permissions: ReadonlySet<string>
  onReview: (review: FolderReview) => void
}) {
  const t = useTranslate()
  const { count, waiting } = useFolderAttention(members, permissions)
  if (!count) {
    return null
  }
  const label =
    count === 1
      ? t('bots.folders.one', '1 needs you')
      : t('bots.folders.many', '{{count}} need you', { count })
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost-muted-inset"
          size="icon-xs"
          className="shrink-0"
          aria-label={label}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onReview(waiting())
          }}
        >
          <CircleAlert className="text-status-warning-text" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function FolderShortcuts({
  bots,
  activeEntryId,
  onReveal
}: {
  bots: Extract<Entry, { kind: 'bot' }>[]
  activeEntryId: string | undefined
  onReveal: (entryId: string) => void
}) {
  const t = useTranslate()
  const active = bots.find(({ id }) => id === activeEntryId)
  const first = bots.slice(0, 3)
  const shortcuts = active
    ? [active, ...first.filter((entry) => entry !== active)].slice(0, 3)
    : first
  return (
    <div className="flex shrink-0 -space-x-1">
      {shortcuts.map(({ id, bot }, index) => {
        const current = id === activeEntryId
        const label = t('bots.folders.revealBot', 'Reveal {{name}} in sidebar', { name: bot.name })
        return (
          <Tooltip key={id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={label}
                aria-current={current || undefined}
                data-bot-folder-shortcut={id}
                className={cn(
                  'bot-sidebar-folder-face relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none hover:z-10 focus-visible:z-20 focus-visible:ring-2 focus-visible:ring-ring',
                  index === 1 && '@max-[10rem]/bot-folder:hidden',
                  index === 2 && '@max-[13rem]/bot-folder:hidden',
                  current && 'z-10'
                )}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation()
                  onReveal(id)
                }}
              >
                <BotSidebarAvatar bot={bot} shortcut />
              </button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}

export function BotFolderRow({
  row,
  permissions,
  onReview,
  onPointerDown,
  onReveal,
  activeEntryId,
  activePath,
  dragging,
  filtered,
  showFilterHint = true
}: {
  row: FolderRow<Entry>
  permissions: ReadonlySet<string>
  onReview: (review: FolderReview) => void
  onPointerDown?: PointerEventHandler<HTMLElement>
  onReveal: (entryId: string) => void
  activeEntryId: string | undefined
  activePath: boolean
  dragging: boolean
  filtered: boolean
  showFilterHint?: boolean
}) {
  const t = useTranslate()
  const menu = useContext(FolderMenuContext)
  const sizeLabelId = useId()
  const pointerStartedOnHeader = useRef(false)
  const { folder, members } = row
  const root = row.depth === 0
  const bots = members.filter((entry) => entry.kind === 'bot')
  const Chevron = folder.folded ? ChevronRight : ChevronDown
  const unread = folder.folded && members.some((e) => e.home.isUnread)
  const color = folder.color ?? (root ? 'var(--color-amber-500)' : 'var(--color-teal-500)')
  return (
    <div
      data-bot-folder={folder.id}
      className={cn('flow-root rounded-lg', dragging && 'opacity-50')}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              BOT_SIDEBAR_ROW_CLASS_NAME,
              'group/folder @container/bot-folder ml-0 min-h-10 gap-1 px-1 py-0.5 hover:bg-worktree-sidebar-accent',
              root && 'mt-1'
            )}
            title={folder.name}
            data-bot-folder-header=""
            data-bot-folder-root={root || undefined}
            data-bot-folder-active-path={activePath || undefined}
            data-project-group-header-drag-handle={onPointerDown ? '' : undefined}
            onPointerDownCapture={() => {
              pointerStartedOnHeader.current = false
            }}
            onPointerDown={(event) => {
              pointerStartedOnHeader.current = true
              onPointerDown?.(event)
            }}
            onClick={(event) => {
              if (event.detail > 0 && !pointerStartedOnHeader.current) {
                return
              }
              void saveFolders((l) => ({
                ...l,
                folders: l.folders.map((f) =>
                  f.id === folder.id ? { ...f, folded: !f.folded } : f
                )
              }))
            }}
          >
            <button
              type="button"
              className="pointer-events-none flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-describedby={sizeLabelId}
              aria-expanded={!folder.folded}
            >
              <Chevron
                aria-hidden
                className="bot-sidebar-folder-chevron size-3.5 shrink-0 text-muted-foreground"
              />
              <span
                aria-hidden
                className="bot-sidebar-folder-icon relative flex size-7 shrink-0 items-center justify-center"
                style={{ color }}
              >
                <Folder className="size-7" strokeWidth={1.25} />
                <span className="bot-sidebar-folder-pocket absolute inset-x-0.5 top-2.5 bottom-1 flex items-center justify-center rounded-sm border">
                  {(!root || folder.icon !== 'Layers') && (
                    <FolderGlyph
                      folder={{ icon: folder.icon }}
                      className="size-3 text-3xs leading-3"
                    />
                  )}
                </span>
              </span>
              <span className="truncate text-[13px] leading-5 font-semibold">{folder.name}</span>
              {unread && (
                <span className="size-1.5 shrink-0 rounded-full bg-current">
                  <span className="sr-only">{t('bots.chats.unread', 'Unread')}</span>
                </span>
              )}
            </button>
            {folder.folded && (
              <>
                <FolderAttention members={members} permissions={permissions} onReview={onReview} />
                {bots.length > 0 && (
                  <FolderShortcuts bots={bots} activeEntryId={activeEntryId} onReveal={onReveal} />
                )}
              </>
            )}
            {/* Menu clicks bubble here through the portal; they must not fold the folder. */}
            <div
              className="shrink-0 overflow-hidden can-hover:w-0 can-hover:group-hover/folder:w-auto can-hover:focus-within:w-auto can-hover:focus-within:overflow-visible can-hover:has-[[data-state=open]]:w-auto"
              onClick={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={t('bots.folders.options', 'Options for {{name}}', {
                      name: folder.name
                    })}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <FolderActions row={row} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <FolderSize id={sizeLabelId} count={bots.length} total={members.length} root={root} />
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <FolderActions row={row} context />
        </ContextMenuContent>
      </ContextMenu>
      {!folder.folded && !row.hasChildren && !members.length && (!filtered || showFilterHint) && (
        <div className="pl-3">
          {filtered ? (
            <p className="px-2.5 py-1 text-xs text-muted-foreground">
              {t('bots.options.noneMatch', 'No bots match these filters.')}
            </p>
          ) : (
            <Button
              variant="ghost-muted"
              size="menu"
              className="w-full justify-start text-left"
              onClick={() => menu?.edit({ kind: 'add', folder })}
            >
              <Plus className="size-3.5" />
              {t('bots.folders.add', 'Add bots or group chats')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
