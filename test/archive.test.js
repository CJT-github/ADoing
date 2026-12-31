import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { crc32 } from 'node:zlib'
import { archive, proposalArchive, prototypeArchive } from '../desktop/records.mjs'

test('offline prototype has one rendered entry point and inert source files', async () => {
  const files = {'index.html':'<script>ignored()</script>', 'css/theme.css':'p{color:red}'}
  const map = await unpack(prototypeArchive('<p>safe</p>',files))
  assert.equal(map.get('index.html'),'<p>safe</p>')
  assert.equal(map.get('source/index.html.txt'),files['index.html'])
  assert.equal(map.get('source/css/theme.css.txt'),files['css/theme.css'])
  for (const unsafe of ['../escape','sub/../../test','\\drive','/absolute','CON.txt','a:b']) {
    assert.throws(()=>prototypeArchive('html',{[unsafe]:'bad'}))
  }
})

test('offline prototype keeps numbered pages separate from the original sources', async () => {
  const pages = ['<p>Overview</p>', '<p>Detail</p>']
  const files = {'view/detail.html':'<script>ignored()</script>'}
  const map = await unpack(prototypeArchive('menu', files, pages))
  assert.deepEqual([...map], [['index.html','menu'], ['page-1.html',pages[0]],
    ['page-2.html',pages[1]], ['source/view/detail.html.txt',files['view/detail.html']]])
})

async function unpack(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer())
  const end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50)
  let p = bytes.readUInt32LE(end + 16)
  const files = new Map()
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    assert.equal(bytes.readUInt32LE(p), 0x02014b50)
    const size = bytes.readUInt32LE(p + 24),
      n = bytes.readUInt16LE(p + 28)
    const offset = bytes.readUInt32LE(p + 42)
    assert.equal(bytes.readUInt32LE(offset), 0x04034b50)
    const name = bytes.subarray(p + 46, p + 46 + n).toString()
    const body = bytes.subarray(offset + 30 + n, offset + 30 + n + size)
    assert.equal(crc32(body), bytes.readUInt32LE(p + 16))
    files.set(name, body.toString())
    p += 46 + n
  }
  assert.equal(p, end)
  return files
}

test('task ZIP includes selected public records without material payloads or profile fields', async () => {
  const t = {
    id: 'T-case-bbbbbb',
    title: '任务',
    profile: 'SECRET',
    events: [{ at: 1, text: 'ok' }],
    chat: [{ by: '我', body: '你好', material: [{ name: 'data', body: 'SECRET' }] }],
  }
  const map = await unpack(archive([t]))
  assert.equal(map.size, 3)
  assert.equal(JSON.parse(map.get(t.id + '/messages.json'))[0].body, '你好')
  assert.equal(JSON.parse(map.get(t.id + '/task.json')).events[0].seq, 1)
  assert.ok(![...map.values()].join('').includes('SECRET'))
  assert.throws(() => archive([{ id: '../outside' }]))
})

test('proposal snapshot stores exact text, keeps HTML inert and refuses traversal', async () => {
  const snap = {
    id: 'T-case',
    documents: { 'tasks.md': '- [ ] 检查\n', 'specs/entry/spec.md': '# Entry' },
    prototype: '<b>preview</b>',
  }
  const map = await unpack(proposalArchive(snap))
  assert.equal(map.get('tasks.md'), snap.documents['tasks.md'])
  assert.equal(map.get('prototype.html.txt'), snap.prototype)
  assert.throws(() => proposalArchive({ documents: { '../other.txt': 'bad' } }))
})
test('task archive links requests, recorded materials, reports and safe prototype paths', async () => {
  const id = 'T-test'
  const row = {
    id,
    events: [{ actorId: 'r:1', attemptId: 'try1', text: 'ok' }],
    modelActivity: [{ id: 'try1', actorId: 'r:1', actor: 'Worker 1', status: 'completed' }],
    files: [
      { path: 'attachments/goal-1/说明.md', data: Buffer.from('正文').toString('base64') },
      { path: 'reports/1.png', data: 'AQID' },
    ],
    prototypes: [{ path: 'prototypes/1/index.html' }],
    previewDocument: '<b>Preview</b>',
    missing: 'unavailable',
  }
  const map = await unpack(archive([row]))
  const task = JSON.parse(map.get(id + '/task.json'))
  assert.equal(task.events[0].actorId, task.executions[0].id)
  assert.equal(
    task.executions[0].attempts[0],
    JSON.parse(map.get(id + '/monitor.json')).modelActivity[0].id,
  )
  assert.equal(map.get(id + '/attachments/goal-1/说明.md'), '正文')
  assert.equal(map.get(id + '/reports/1.png'), '\x01\x02\x03')
  assert.equal(map.get(id + '/' + task.prototypes[0].path), '<b>Preview</b>')
  assert.equal(map.get(id + '/missing-files.txt'), 'unavailable')
  for (const path of ['reports/../escape', 'attachments/evil\\file', 'C:/escape', 'artifacts/x:y']) {
    assert.throws(() => archive([{ id, files: [{ path, data: '' }] }]))
  }
})
