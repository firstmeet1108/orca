'use strict'

const { ipcRenderer } = require('electron')

;(function installPreviewFolderSeed() {
  try {
    if (window.top !== window) {
      return
    }
    if (location.protocol !== 'file:') {
      return
    }
    let pathname = ''
    try {
      pathname = decodeURIComponent(location.pathname)
    } catch {
      pathname = location.pathname
    }
    const normalizedPath = pathname.replace(/\\/g, '/')
    if (!/(^|\/)out\/renderer\//.test(normalizedPath)) {
      return
    }
    const canonicalKey = 'orca.botSidebarFolders.v1'
    const state = ipcRenderer.sendSync('orca-preview-folder-seed:get')
    if (
      !state ||
      state.status !== 'available' ||
      typeof state.raw !== 'string' ||
      typeof state.seedHash !== 'string'
    ) {
      return
    }
    let existing = null
    try {
      existing = window.localStorage.getItem(canonicalKey)
    } catch {
      return
    }
    if (existing === null) {
      try {
        window.localStorage.setItem(canonicalKey, state.raw)
      } catch {
        return
      }
    }
    let readback = null
    try {
      readback = window.localStorage.getItem(canonicalKey)
    } catch {
      return
    }
    if (existing === null ? readback !== state.raw : readback !== existing) {
      return
    }
    ipcRenderer.sendSync('orca-preview-folder-seed:consume', { seedHash: state.seedHash })
  } catch {
    // Never block renderer boot; an unconsumed seed may retry on the next launch.
  }
})()
