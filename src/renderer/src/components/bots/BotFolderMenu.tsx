import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRepoLucideIconOptions, RepoIconGlyph } from '../repo/repo-icon'
import { createContext, createElement, useContext, type CSSProperties } from 'react'
import {
  House,
  Puzzle,
  CalendarDays,
  Clock,
  Mail,
  MessagesSquare,
  Users,
  Contact,
  ClipboardList,
  Target,
  Flag,
  Bookmark,
  GraduationCap,
  Newspaper,
  NotebookPen,
  ShoppingCart,
  Wallet,
  Landmark,
  TrendingUp,
  Plane,
  MapPin,
  Sun,
  Moon,
  Headphones,
  Film,
  Gamepad2,
  Gift,
  Leaf,
  Mountain,
  Flame,
  Zap,
  KeyRound,
  Lock,
  HeartPulse,
  Dumbbell,
  Languages,
  Search,
  Network,
  Workflow,
  MapPinned,
  PenTool,
  Mic,
  Radio,
  Bell,
  Truck,
  ShoppingBag,
  Trophy,
  Megaphone,
  Telescope,
  Settings2,
  FlaskConical,
  Layers,
  CodeXml,
  Heart,
  Star,
  BookOpen,
  ChartColumn,
  Lightbulb,
  Music,
  Camera,
  Coffee,
  Shield,
  Compass,
  Brain,
  Terminal,
  Cloud,
  FolderInput,
  FolderPlus,
  FolderMinus,
  Check,
  type LucideIcon
} from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { botFolderKey } from '../../../../shared/bots/bot-folder-tree'
import { botFolderPath, type BotFolder, type listBotFolders } from './bot-sidebar-folders'

const folderIcons = {
  Layers,
  Megaphone,
  Telescope,
  Settings: Settings2,
  Flask: FlaskConical,
  Code: CodeXml,
  Heart,
  Star,
  Book: BookOpen,
  Chart: ChartColumn,
  Lightbulb,
  Music,
  Camera,
  Coffee,
  Shield,
  Compass,
  Brain,
  Terminal,
  Cloud,
  House,
  Puzzle,
  CalendarDays,
  Clock,
  Mail,
  MessagesSquare,
  Users,
  Contact,
  ClipboardList,
  Target,
  Flag,
  Bookmark,
  GraduationCap,
  Newspaper,
  NotebookPen,
  ShoppingCart,
  Wallet,
  Landmark,
  TrendingUp,
  Plane,
  MapPin,
  Sun,
  Moon,
  Headphones,
  Film,
  Gamepad2,
  Gift,
  Leaf,
  Mountain,
  Flame,
  Zap,
  KeyRound,
  Lock,
  HeartPulse,
  Dumbbell,
  Languages,
  Search,
  Network,
  Workflow,
  MapPinned,
  PenTool,
  Mic,
  Radio,
  Bell,
  Truck,
  ShoppingBag,
  Trophy
}

export const getFolderIcons = createLocalizedCatalog(() => {
  const icons = new Map<string, LucideIcon>(Object.entries(folderIcons))
  for (const { name, icon } of getRepoLucideIconOptions()) {
    if (name !== 'Code2' && name !== 'SquareTerminal') {
      icons.set(name, icon)
    }
  }
  return icons
})

/** A quiet wash of the folder's color behind its icon. */
export function folderTint(color: string | undefined): CSSProperties | undefined {
  return color
    ? { color, backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)` }
    : undefined
}

export function FolderGlyph({
  folder,
  className
}: {
  folder: Pick<BotFolder, 'icon' | 'color'>
  className?: string
}) {
  const { icon, color } = folder
  if (typeof icon !== 'string') {
    return (
      <RepoIconGlyph
        repoIcon={icon}
        iconClassName={icon.type === 'image' ? 'rounded-[22%] object-cover' : undefined}
        color={color}
        className={cn('size-4 shrink-0 text-base', className)}
      />
    )
  }
  return createElement(getFolderIcons().get(icon) ?? Layers, {
    className: cn('size-4 shrink-0', !color && 'text-muted-foreground', className),
    style: { color },
    'aria-hidden': true
  })
}
export type FolderAction =
  | { kind: 'new'; keys: readonly string[]; parentId?: string }
  | { kind: 'rename' | 'icon' | 'delete' | 'add'; folder: BotFolder }

export const FolderMenuContext = createContext<{
  byKey: ReadonlyMap<string, BotFolder>
  choices: ReturnType<typeof listBotFolders>
  manualOrder?: readonly string[]
  edit: (action: FolderAction) => void
  move: (keys: readonly string[], id: string | null) => void
} | null>(null)

export function botFolderIndent(depth: number): CSSProperties | undefined {
  return depth
    ? { paddingInlineStart: `calc(var(--spacing) * ${Math.min(depth, 8) * 3})` }
    : undefined
}

export function MoveToBotFolder({
  keys,
  folder,
  context = true
}: {
  keys: readonly string[]
  folder?: BotFolder
  context?: boolean
}) {
  const menu = useContext(FolderMenuContext)
  const t = useTranslate()
  if (!menu) {
    return null
  }
  const parent = folder && menu.byKey.get(botFolderKey(folder.id))
  const grandparent = parent && menu.byKey.get(botFolderKey(parent.id))
  const inFolder = keys.some((key) => menu.byKey.has(key))
  const choices = menu.choices.filter(
    ({ folder: destination }) =>
      !folder ||
      (destination.id !== folder.id &&
        !botFolderPath(menu.byKey, botFolderKey(destination.id)).some(({ id }) => id === folder.id))
  )
  const Sub = context ? ContextMenuSub : DropdownMenuSub
  const Trigger = context ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const Content = context ? ContextMenuSubContent : DropdownMenuSubContent
  const Item = context ? ContextMenuItem : DropdownMenuItem
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator
  return (
    <Sub>
      <Trigger disabled={!!folder && !parent && choices.length === 0}>
        <FolderInput />
        {t('bots.folders.move', 'Move to folder')}
      </Trigger>
      <Content className="w-52">
        <div className="scrollbar-sleek max-h-80 overflow-y-auto">
          {!folder && (
            <Item onSelect={() => menu.edit({ kind: 'new', keys })}>
              <FolderPlus />
              {t('bots.folders.new', 'New folder')}
            </Item>
          )}
          {parent && (
            <Item onSelect={() => menu.move(keys, grandparent?.id ?? null)}>
              <FolderMinus />
              {t('bots.folders.outOneLevel', 'Move up one level')}
            </Item>
          )}
          {inFolder && (
            <Item onSelect={() => menu.move(keys, null)}>
              <FolderMinus />
              {folder
                ? t('bots.folders.toTop', 'Move to top level')
                : t('bots.folders.none', 'No folder')}
            </Item>
          )}
          {(!folder || inFolder) && choices.length > 0 && <Separator className="mx-0" />}
          {choices.map(({ folder: destination, depth }) => {
            const current = keys.every((key) => menu.byKey.get(key) === destination)
            return (
              <Item
                key={destination.id}
                disabled={current}
                onSelect={() => menu.move(keys, destination.id)}
              >
                <span
                  className="flex min-w-0 flex-1 items-center gap-2"
                  style={botFolderIndent(depth)}
                >
                  <FolderGlyph folder={destination} />
                  <span className="min-w-0 truncate" title={destination.name}>
                    {destination.name}
                  </span>
                </span>
                {current && <Check />}
              </Item>
            )
          })}
        </div>
      </Content>
    </Sub>
  )
}
