import { expect, it } from 'vitest'
import {
  arrangeByFolders,
  arrangeByFoldersTree,
  botFolderMirrorOf,
  normalizeBotFolderMirror
} from './bot-folder-mirror'

it('places every row once in phone order despite stale or conflicting folder claims', () => {
  const mirror = normalizeBotFolderMirror({
    folders: [
      null,
      { id: 'x', name: ' ', keys: ['local/e'] },
      { id: 'b', name: 'Research', folded: true, keys: ['local/b', 'local/a', 'local/gone', 4] },
      { id: 'b', name: 'Duplicate', keys: ['local/e'] },
      { id: 'bad', name: 'Broken', keys: 'local/e' },
      { id: 'empty', name: 'Empty', keys: [] },
      { id: 'a', name: 'Work', keys: ['local/a', 'runtime:other/c', 'shared', 'local/d'] }
    ]
  })
  const rows = [
    'local/d',
    'local/e',
    'local/a',
    'shared',
    'local/c',
    'local/b',
    'runtime:other/c',
    'local/f'
  ]
  expect(arrangeByFolders(rows, mirror, (row) => (row === 'shared' ? null : row))).toEqual({
    loose: ['local/e', 'shared', 'local/c', 'local/f'],
    folders: [
      { id: 'b', name: 'Research', folded: true, rows: ['local/a', 'local/b'] },
      { id: 'a', name: 'Work', folded: false, rows: ['local/d', 'runtime:other/c'] }
    ]
  })
})

const picture = { type: 'image', source: 'upload', src: 'data:image/png;base64,AAAA' } as const
const folder = (id: string, name: string, icon?: unknown, color?: string) => ({
  id,
  name,
  folded: false,
  keys: [`local/${id}`],
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer must also survive malformed stored icons.
  icon: icon as never,
  color
})

it("sends glyph, emoji, letters and colour, and turns a picture into its name's letters", () => {
  const sent = botFolderMirrorOf({
    folders: [
      folder('a', 'Work', 'Flask', '#ABC'),
      folder('b', 'Fun', { type: 'emoji', emoji: '🎉' }),
      folder('c', 'Mine', { type: 'letters', text: 'ab' }, '#123456'),
      folder('d', 'Design Team', picture),
      folder('e', 'デザイン', picture),
      folder('f', '🎉 !!', picture)
    ]
  })
  expect(sent.folders.map(({ name, icon, color }) => [name, icon, color])).toEqual([
    ['Work', { type: 'lucide', name: 'Flask' }, '#aabbcc'],
    ['Fun', { type: 'emoji', emoji: '🎉' }, undefined],
    ['Mine', { type: 'letters', text: 'ab' }, '#123456'],
    ['Design Team', { type: 'letters', text: 'DE' }, undefined],
    ['デザイン', { type: 'letters', text: 'デザ' }, undefined],
    ['🎉 !!', undefined, undefined]
  ])
  expect(JSON.stringify(sent)).not.toContain('data:')
  // Host, phone and saved copy read it the same way.
  expect(normalizeBotFolderMirror(JSON.parse(JSON.stringify(sent)))).toEqual(sent)
})

it('drops a picture or a bad field from a copy it reads, and keeps the folder', () => {
  const read = normalizeBotFolderMirror({
    folders: [
      folder('a', 'Picture', picture),
      folder('b', 'Long', { type: 'emoji', emoji: 'x'.repeat(100_000) }, `#${'1'.repeat(100_000)}`),
      folder('c', 'Glyph', 'N'.repeat(41), 'blue'),
      folder('d', 'Wrong', { type: 'letters', text: 7 }, 'red'),
      folder('e', 'Odd', 'constructor', '#fff')
    ]
  })
  expect(read.folders.map(({ name, icon, color }) => [name, icon, color])).toEqual([
    ['Picture', undefined, undefined],
    ['Long', undefined, undefined],
    ['Glyph', undefined, undefined],
    ['Wrong', undefined, undefined],
    ['Odd', { type: 'lucide', name: 'constructor' }, '#ffffff']
  ])
  expect(read.folders.every((entry) => entry.keys.length === 1)).toBe(true)
})

it('keeps flat mirror output unchanged and carries nested parents without structural keys', () => {
  const flat = botFolderMirrorOf({
    folders: [
      { id: 'work', name: 'Work', folded: true, keys: ['local/a'], icon: 'Flask', color: '#abc' }
    ]
  })
  expect(JSON.stringify(flat)).toBe(
    JSON.stringify({
      folders: [
        {
          id: 'work',
          name: 'Work',
          folded: true,
          keys: ['local/a'],
          icon: { type: 'lucide', name: 'Flask' },
          color: '#aabbcc'
        }
      ]
    })
  )
  expect('parentId' in flat.folders[0]!).toBe(false)
  const nested = botFolderMirrorOf({
    folders: [
      { id: 'root', name: 'Root', folded: false, keys: ['local/a', 'folder:child'] },
      { id: 'child', name: 'Child', folded: false, keys: ['local/b'], parentId: 'root' }
    ]
  })
  expect(nested.folders).toEqual([
    { id: 'root', name: 'Root', folded: false, keys: ['local/a'] },
    { id: 'child', name: 'Child', folded: false, keys: ['local/b'], parentId: 'root' }
  ])
  expect(normalizeBotFolderMirror(JSON.parse(JSON.stringify(nested)))).toEqual(nested)
})

it('breaks missing, self and cyclic mirror parents while retaining every folder and member', () => {
  const mirror = normalizeBotFolderMirror({
    folders: [
      { id: 'a', name: 'A', keys: ['local/a', 'folder:b'], parentId: 'missing' },
      { id: 'b', name: 'B', keys: ['local/b', 'folder:a'], parentId: 'a' },
      { id: 'c', name: 'C', keys: ['local/c'], parentId: 'c' }
    ]
  })
  expect(mirror.folders).toEqual([
    { id: 'a', name: 'A', folded: false, keys: ['local/a'] },
    { id: 'b', name: 'B', folded: false, keys: ['local/b'], parentId: 'a' },
    { id: 'c', name: 'C', folded: false, keys: ['local/c'] }
  ])
})

it('arranges nested folders recursively and keeps empty ancestors with descendant rows', () => {
  const mirror = normalizeBotFolderMirror({
    folders: [
      { id: 'root', name: 'Root', keys: [] },
      { id: 'child', name: 'Child', keys: ['local/b'], parentId: 'root' },
      { id: 'leaf', name: 'Leaf', keys: ['local/c'], parentId: 'child' }
    ]
  })
  const rows = ['local/a', 'local/b', 'local/c', 'local/d']
  const arranged = arrangeByFoldersTree(rows, mirror, (row) => (row === 'local/d' ? null : row))
  expect(arranged.loose).toEqual(['local/a', 'local/d'])
  expect(arranged.folders).toHaveLength(1)
  expect(arranged.folders[0]).toMatchObject({
    id: 'root',
    depth: 0,
    rows: [],
    allRows: ['local/b', 'local/c'],
    children: [
      {
        id: 'child',
        parentId: 'root',
        depth: 1,
        rows: ['local/b'],
        allRows: ['local/b', 'local/c'],
        children: [
          { id: 'leaf', parentId: 'child', depth: 2, rows: ['local/c'], allRows: ['local/c'] }
        ]
      }
    ]
  })
  expect(arranged.allFolders.map((folder) => [folder.id, folder.depth])).toEqual([
    ['root', 0],
    ['child', 1],
    ['leaf', 2]
  ])
})
