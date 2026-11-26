import React from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

/** Removes only the folder; its bots and subfolders move to the parent. */
export function BotFolderRemoveDialog({
  open,
  folderName,
  parentName,
  onOpenChange,
  onConfirm
}: {
  open: boolean
  folderName: string
  parentName: string
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t('bots.folders.removeTitle', 'Remove folder')}
          </DialogTitle>
          <DialogDescription className="text-xs">
            <Trans
              i18n={i18n}
              defaults={t(
                'bots.folders.removeDescription',
                'Remove <name>{{name}}</name>? Its bots and subfolders move to <parent>{{parent}}</parent>. No bots are deleted.'
              )}
              values={{ name: folderName, parent: parentName }}
              components={{
                name: <span className="break-all font-medium text-foreground" />,
                parent: <span className="font-medium text-foreground" />
              }}
            />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-xs"
            onClick={() => onOpenChange(false)}
          >
            {t('bots.folders.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sm" className="text-xs" onClick={onConfirm}>
            {t('bots.folders.removeConfirm', 'Remove folder')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
