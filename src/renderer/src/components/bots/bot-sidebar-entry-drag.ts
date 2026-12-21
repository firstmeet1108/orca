import type { PointerEvent } from 'react'
import type { BotSidebarEntryDrag } from './BotSidebarDragFrame'

export function botSidebarEntryDrag(
  enabled: boolean,
  index: number,
  id: string,
  draggingId: string | null,
  offsets: ReadonlyMap<string, number> | undefined,
  onPointerDown: (event: PointerEvent<HTMLElement>) => void
): BotSidebarEntryDrag | undefined {
  if (!enabled) {
    return undefined
  }
  return {
    index,
    dragging: draggingId === id,
    settling: draggingId !== null,
    offset: offsets?.get(id) ?? 0,
    onPointerDown
  }
}
