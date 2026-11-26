import React, { useState } from 'react'
import {
  Bot as BotIcon,
  Download,
  FolderPlus,
  LayoutTemplate,
  Link2,
  Plus,
  Users
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

// The + menu's rows only: 28px tall (a 20px line in the item's own 4px padding), roomier than other menus.
const BOT_MENU_ROW = 'flex min-h-5 items-center gap-2'

/** The Bots header's + menu: add a bot, a group, or a folder, or import one. */
export function BotSidebarNewMenu({
  botCount,
  onNewBot,
  onNewGroup,
  onNewFolder,
  onBrowseTemplates,
  onFromLink,
  onImport
}: {
  botCount: number
  onNewBot: () => void
  onNewGroup: () => void
  onNewFolder: () => void
  onBrowseTemplates: () => void
  onFromLink: () => void
  onImport: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const label = t('bots.section.new', 'New bot or group')
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0"
              aria-label={label}
            >
              <Plus className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="bottom" align="start" sideOffset={6}>
        {/* New bot opens its dialog on click or Enter; hover or › shows the other ways to add one. */}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            onClick={(event) => {
              event.preventDefault()
              onNewBot()
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onNewBot()
              }
            }}
          >
            <span className={BOT_MENU_ROW}>
              <BotIcon className="size-3.5" />
              {t('bots.section.newBot', 'New bot')}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem onSelect={onNewBot}>
              <span className={BOT_MENU_ROW}>
                <Plus className="size-3.5" />
                {t('bots.section.startFromScratch', 'Start from scratch')}
              </span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onBrowseTemplates}>
              <span className={BOT_MENU_ROW}>
                <LayoutTemplate className="size-3.5" />
                {t('bots.templates.browse', 'Browse templates')}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onFromLink}>
              <span className={BOT_MENU_ROW}>
                <Link2 className="size-3.5" />
                {t('bots.share.receive.fromLinkMenu', 'From a link…')}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onImport}>
              <span className={BOT_MENU_ROW}>
                <Download className="size-3.5" />
                {t('bots.import.menu', 'Import from another app…')}
              </span>
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {/* A group needs two bots to talk to each other. */}
        <DropdownMenuItem disabled={botCount < 2} onSelect={onNewGroup}>
          <span className={BOT_MENU_ROW}>
            <Users className="size-3.5" />
            {t('bots.groups.newGroup', 'New group')}
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onNewFolder}>
          <span className={BOT_MENU_ROW}>
            <FolderPlus className="size-3.5" />
            {t('bots.folders.new', 'New folder')}
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
