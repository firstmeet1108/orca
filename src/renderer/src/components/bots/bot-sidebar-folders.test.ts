import { expect, it } from 'vitest'
import {
  arrangeFolders,
  createBotFolder,
  deleteBotFolder,
  listBotFolders,
  moveToFolder,
  readFolderLayout,
  reorderFolder,
  unfoldFolderPath,
  type BotFolder,
  type FolderLayout
} from './bot-sidebar-folders'

const newFolder = (id: string, keys: string[] = []): BotFolder => ({
  id,
  name: id,
  icon: 'Layers',
  folded: true,
  keys
})

it('keeps a disconnected host’s placement through a partial roster move and reload', () => {
  const saved = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', icon: 'Box', folded: true, keys: ['peer/a', 'local/a'] },
        { id: 'home', name: 'Home', icon: 'Star', folded: false, keys: ['local/b', 'local/c'] }
      ],
      loose: []
    })
  )
  const moved = moveToFolder(saved, ['local/a', 'local/b'], { folder: 'home' })
  const restored = readFolderLayout(JSON.stringify(moved))
  const roster = ['local/a', 'peer/a', 'local/b', 'local/c'].map((id) => ({ id }))
  const { rows } = arrangeFolders(roster, restored, true)
  expect(rows.map((row) => row.id)).toEqual([
    'folder:work',
    'folder:home',
    'local/b',
    'local/c',
    'local/a'
  ])
  expect(restored.folders[0]?.keys).toEqual(['peer/a'])
})

it('restores legacy and custom folder marks without loading external images', () => {
  const icons = [
    'Telescope',
    { type: 'letters', text: 'PD' },
    { type: 'emoji', emoji: '🚀' },
    { type: 'image', source: 'github', src: 'https://github.com/example.png' }
  ]
  const folders = icons.map((icon, i) => ({
    id: String(i),
    name: String(i),
    icon,
    keys: [],
    color: '#f90'
  }))
  const restored = readFolderLayout(JSON.stringify({ folders, loose: [] }))
  expect(restored.folders.map((f) => f.icon)).toEqual([
    'Telescope',
    { type: 'letters', text: 'PD' },
    { type: 'emoji', emoji: '🚀' },
    'Layers'
  ])
  expect(restored.folders[1]?.color).toBe('#ff9900')
})

it('keeps manual top-level order editable after deleting the last folder and reloading', () => {
  const ids = ['a', 'b', 'c']
  const entries = ids.map((id) => ({ id }))
  const layout = {
    folders: [{ id: 'work', name: 'Work', icon: 'Box', folded: false, keys: [] }],
    loose: []
  }
  const moved = moveToFolder(layout, ['c'], { folder: null, relativeTo: 'a' }, ids)
  const restored = readFolderLayout(JSON.stringify(deleteBotFolder(moved, 'work')))
  expect(arrangeFolders(entries, restored, true).visible.map((e) => e.id)).toEqual(['c', 'a', 'b'])
  const next = moveToFolder(restored, ['b'], { folder: null, relativeTo: 'a' }, ids)
  expect(arrangeFolders(entries, next, true).visible.map((e) => e.id)).toEqual(['c', 'b', 'a'])
})

it('does not refile a bot when another window has moved its drop target', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', keys: ['local/a'] },
        { id: 'home', name: 'Home', keys: ['peer/b'] }
      ]
    })
  )
  const moved = moveToFolder(layout, ['peer/b'], { folder: 'work' })
  const stale = moveToFolder(moved, ['local/a'], { folder: 'home', relativeTo: 'peer/b' })
  expect(stale.folders.map((f) => f.keys)).toEqual([['local/a', 'peer/b'], []])
})

it('keeps following host order after a drop that did not change the order', () => {
  const layout = readFolderLayout('{"folders":[{"id":"work","name":"Work","keys":[]}]}')
  const dropped = moveToFolder(layout, ['a'], { folder: null, relativeTo: 'b' }, ['a', 'b'])
  const restored = readFolderLayout(JSON.stringify(deleteBotFolder(dropped, 'work')))
  const { visible } = arrangeFolders([{ id: 'b' }, { id: 'a' }], restored, true)
  expect(visible.map((entry) => entry.id)).toEqual(['b', 'a'])
})

it('keeps mixed folder positions across a partial roster edit and reload', () => {
  const initial = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', keys: ['local/c'] },
        { id: 'home', name: 'Home', keys: [] }
      ]
    })
  )
  const roster = ['local/a', 'peer/b', 'local/c', 'local/d']
  const before = moveToFolder(
    initial,
    ['local/a'],
    { folder: null, relativeTo: 'folder:work' },
    roster
  )
  const mixed = reorderFolder(before, 'folder:home', 'peer/b', true, roster)
  const filed = moveToFolder(mixed, ['local/a'], { folder: 'work' })
  const restored = readFolderLayout(JSON.stringify(filed))
  const { rows } = arrangeFolders(
    roster.map((id) => ({ id })),
    restored,
    true
  )
  expect(rows.map((row) => row.id)).toEqual([
    'folder:work',
    'local/c',
    'local/a',
    'peer/b',
    'folder:home',
    'local/d'
  ])
})

it('keeps a newly arrived bot above a folder when the last saved bot above it is filed', () => {
  const initial = readFolderLayout('{"folders":[{"id":"work","name":"Work","keys":[]}]}')
  const mixed = moveToFolder(initial, ['local/a'], { folder: null, relativeTo: 'folder:work' }, [
    'local/a'
  ])
  const roster = ['local/x', 'local/a']
  const filed = moveToFolder(mixed, ['local/a'], { folder: 'work' }, roster)
  const restored = readFolderLayout(JSON.stringify(filed))
  expect(
    arrangeFolders(
      roster.map((id) => ({ id })),
      restored,
      true
    ).rows.map((row) => row.id)
  ).toEqual(['local/x', 'folder:work', 'local/a'])
})

it('round-trips the v1.4.316 flat layout without dropping folders or members', () => {
  const raw = JSON.stringify({
    folders: [
      { id: 'work', name: 'Work', icon: 'Flask', folded: false, keys: ['local/a', 'local/g'] },
      { id: 'home', name: 'Home', icon: 'Star', folded: true, keys: ['local/b'] }
    ],
    loose: ['local/c']
  })
  const layout = readFolderLayout(raw)
  expect(JSON.stringify(layout)).toBe(raw)
})

it('builds a nested tree, unfolds its ancestor path, and aggregates folded subtree members', () => {
  let layout: FolderLayout = createBotFolder({ folders: [], loose: [] }, newFolder('root'), null)
  layout = createBotFolder(layout, newFolder('child'), 'root')
  layout = moveToFolder(layout, ['local/a', 'local/b'], { folder: 'child' }, ['local/a', 'local/b'])
  const restored = readFolderLayout(JSON.stringify(layout))
  expect(
    listBotFolders(restored).map(({ folder, depth, parentId }) => [folder.id, depth, parentId])
  ).toEqual([
    ['root', 0, undefined],
    ['child', 1, 'root']
  ])
  const closed = arrangeFolders([{ id: 'local/a' }, { id: 'local/b' }], restored, true)
  expect(closed.rows.map((row) => row.id)).toEqual(['folder:root'])
  expect(closed.visible).toEqual([])
  expect(closed.all.map((entry) => entry.id)).toEqual(['local/a', 'local/b'])
  expect(closed.rows[0]).toMatchObject({
    kind: 'folder',
    members: [{ id: 'local/a' }, { id: 'local/b' }],
    hasChildren: true,
    depth: 0
  })
  const opened = unfoldFolderPath(restored, 'local/a')
  expect(opened.folders.every((folder) => !folder.folded)).toBe(true)
  const visible = arrangeFolders([{ id: 'local/a' }, { id: 'local/b' }], opened, true)
  expect(visible.visible.map((entry) => entry.id)).toEqual(['local/a', 'local/b'])
  expect(visible.depthById).toEqual(
    new Map([
      ['local/a', 2],
      ['local/b', 2]
    ])
  )
})

it('recovers missing, self and cyclic parent links without losing folders or members', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'a', name: 'A', keys: ['local/a', 'folder:missing', 'folder:b'] },
        { id: 'b', name: 'B', keys: ['local/b', 'folder:a'] },
        { id: 'c', name: 'C', keys: ['local/c', 'folder:c'] }
      ],
      loose: []
    })
  )
  expect(
    listBotFolders(layout).map(({ folder, depth, parentId }) => [folder.id, depth, parentId])
  ).toEqual([
    ['a', 0, undefined],
    ['b', 1, 'a'],
    ['c', 0, undefined]
  ])
  const placed = arrangeFolders(
    ['local/a', 'local/b', 'local/c'].map((id) => ({ id })),
    layout,
    true
  )
  expect(placed.all.map((entry) => entry.id).sort()).toEqual(['local/a', 'local/b', 'local/c'])
})

it('promotes direct members and child folders when a nested or top-level folder is deleted', () => {
  const nested = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'root', name: 'Root', keys: ['x', 'folder:child', 'y'] },
        { id: 'child', name: 'Child', keys: ['m', 'folder:grand'] },
        { id: 'grand', name: 'Grand', keys: ['n'] }
      ],
      loose: ['z']
    })
  )
  const withoutChild = deleteBotFolder(nested, 'child')
  expect(withoutChild.folders.map((folder) => folder.id)).toEqual(['root', 'grand'])
  expect(withoutChild.folders.find((folder) => folder.id === 'root')?.keys).toEqual([
    'x',
    'm',
    'folder:grand',
    'y'
  ])
  const withoutRoot = readFolderLayout(JSON.stringify(deleteBotFolder(nested, 'root')))
  expect(withoutRoot.folders.map((folder) => folder.id).sort()).toEqual(['child', 'grand'])
  expect(
    listBotFolders(withoutRoot).some(
      ({ folder, parentId }) => folder.id === 'grand' && parentId === 'child'
    )
  ).toBe(true)
  const hostOrder = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'root', name: 'Root', keys: ['x', 'folder:child', 'y'] },
        { id: 'child', name: 'Child', keys: ['n'] }
      ],
      loose: []
    })
  )
  const deleted = deleteBotFolder(hostOrder, 'root')
  expect(deleted.folders.map((folder) => folder.id)).toEqual(['child'])
  expect(deleted.loose).toEqual([])
  const entries = ['x', 'y', 'n'].map((id) => ({ id }))
  expect(
    arrangeFolders(entries, deleted, true)
      .all.map((entry) => entry.id)
      .sort()
  ).toEqual(['n', 'x', 'y'])
})

it('rejects self, descendant and cyclic folder moves and preserves nested folders on reorder', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'a', name: 'A', keys: ['folder:b', 'folder:c'] },
        { id: 'b', name: 'B', keys: ['folder:d'] },
        { id: 'c', name: 'C', keys: ['local/c'] },
        { id: 'd', name: 'D', keys: ['local/d'] }
      ],
      loose: []
    })
  )
  expect(moveToFolder(layout, ['folder:a'], { folder: 'a' })).toBe(layout)
  expect(moveToFolder(layout, ['folder:a'], { folder: 'c' })).toBe(layout)
  expect(moveToFolder(layout, ['folder:b'], { folder: 'd' })).toBe(layout)
  expect(moveToFolder(layout, ['folder:missing'], { folder: 'a' })).toBe(layout)
  const reordered = readFolderLayout(
    JSON.stringify(reorderFolder(layout, 'folder:c', 'folder:b', false))
  )
  expect(reordered.folders.find((folder) => folder.id === 'a')?.keys).toEqual([
    'folder:c',
    'folder:b'
  ])
  expect(reordered.folders.find((folder) => folder.id === 'b')?.keys).toEqual(['folder:d'])
  expect(listBotFolders(reordered).map(({ folder, parentId }) => [folder.id, parentId])).toEqual([
    ['a', undefined],
    ['c', 'a'],
    ['b', 'a'],
    ['d', 'b']
  ])
})
