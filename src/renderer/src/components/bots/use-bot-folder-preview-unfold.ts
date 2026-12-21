import { useLayoutEffect } from 'react'
import { unfoldBotFolder } from './bot-folder-storage'

export function useBotFolderPreviewUnfold(
  foldersEnabled: boolean,
  previewId: string | undefined
): void {
  useLayoutEffect(() => {
    if (!foldersEnabled || !previewId) {
      return undefined
    }
    let current = true
    unfoldBotFolder(previewId, () => current)
    return () => {
      current = false
    }
  }, [foldersEnabled, previewId])
}
