import test from 'node:test'
import assert from 'node:assert/strict'
import { citationFor } from '../src/client/citations.ts'
import { workspaceApi } from '../src/client/api.ts'

const text = (text: string) => [{ kind: 'text', text }]

test('decoded Markdown button targets retain original line ranges, independent of labels', () => {
  const file = 'C:/源 码/A.cs'
  const body = text('[启动](<C:/%E6%BA%90%20%E7%A0%81/A.cs#L26-L80>) [A.cs:914](<C:/源 码/A.cs#L914>)')
  assert.deepEqual(citationFor(file, '启动', body), { file, line: 26, endLine: 80 })
  assert.deepEqual(citationFor(file, 'A.cs:914', body), { file, line: 914 })
  assert.deepEqual(citationFor('src\\x.ts', 'x', text('[x](src%5Cx.ts)')), { file: 'src\\x.ts' })
  assert.deepEqual(citationFor('a.cs', 'x', text('```md\n[x](a.cs#L2)\n```\n[x](a.cs#L5)')), {
    file: 'a.cs',
    line: 5,
  })
})

test('media, nonmatching sources and broken escapes stay with DSH', () => {
  for (const file of ['a.mp4', 'a.pdf', 'a.png', 'a.docx', 'a.xlsx', 'a.pptx'])
    assert.equal(citationFor(file, 'x', text(`[x](${file})`)), undefined)
  for (const dest of [
    'https://example.org/x.cs',
    'http://example.org/x.cs',
    'command:x.cs',
    '%xx/x.cs',
    'other.cs',
  ])
    assert.equal(citationFor('x.cs', 'x', text(`[x](${dest})`)), undefined)
})

test('route only the selected citation through the bound session and validated root', async () => {
  const calls: unknown[] = []
  const api = workspaceApi(
    {
      async call(_, op, body) {
        calls.push([op, body])
        return { ok: true, value: { root: 'C:/work' } }
      },
    },
    's1',
    new AbortController().signal,
  )
  const target = { file: 'A.cs', line: 3, endLine: 9 }
  const { root } = await api.url(target)
  await api.citation(root, target)
  assert.deepEqual(calls, [
    ['citation-url', { sessionId: 's1', ...target }],
    ['citation', { sessionId: 's1', root, ...target }],
  ])
})
