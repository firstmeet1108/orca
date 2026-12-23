import { Bot as Robot } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_AVATAR_COLORS, isDarkBotAvatarColor } from '../../../../shared/bots/bot-avatar-color'
import { BotAvatar } from './BotAvatar'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

const robotColors = BOT_AVATAR_COLORS.filter(
  (color) => color !== '#ffffff' && !isDarkBotAvatarColor(color)
)

function robotColor(bot: Bot): string {
  if (bot.avatarColor) {
    return bot.avatarColor
  }
  const key = botSidebarEntryKey(bot)
  let slot = 0
  for (let index = 0; index < key.length; index++) {
    slot = (Math.imul(slot, 31) + key.charCodeAt(index)) >>> 0
  }
  return robotColors[slot % robotColors.length]!
}

export function BotSidebarAvatar({ bot, shortcut = false }: { bot: Bot; shortcut?: boolean }) {
  const size = shortcut ? 'size-5 text-3xs' : 'size-8 text-sm'
  if (bot.avatar !== null) {
    return (
      <BotAvatar
        bot={bot}
        className={cn(size, 'rounded-full')}
        readUpload={!shortcut || bot.hostId === LOCAL_EXECUTION_HOST_ID}
      />
    )
  }

  const color = robotColor(bot)
  return (
    <span
      aria-hidden
      className={cn('flex shrink-0 items-center justify-center rounded-full', size)}
      style={{
        backgroundColor: color,
        color: isDarkBotAvatarColor(color) ? 'var(--color-white)' : 'var(--color-black)'
      }}
    >
      <Robot className={shortcut ? 'size-3.5' : 'size-5'} />
    </span>
  )
}
