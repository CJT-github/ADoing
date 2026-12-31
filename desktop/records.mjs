// ZIP32 stored entries, UTF-8 names. Limit size before constructing the download.
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0)
  return i
})
function crc32(bytes) {
  let value = 0xffffffff
  for (const b of bytes) value = crcTable[(value ^ b) & 255] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}
function header(length, fields) {
  const data = new Uint8Array(length),
    view = new DataView(data.buffer)
  for (const [offset, value, width] of fields) {
    if (width === 4) view.setUint32(offset, value, true)
    else view.setUint16(offset, value, true)
  }
  return data
}
function makeZip(write) {
  const encoder = new TextEncoder(),
    local = [],
    index = []
  let pos = 0,
    size = 0
  function entry(path, content) {
    const bytes =
      content instanceof Uint8Array
        ? content
        : encoder.encode(typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
    const name = encoder.encode(path)
    const attributes = [
      [4, 20],
      [6, 0x800],
      [12, 33],
      [14, crc32(bytes), 4],
      [18, bytes.length, 4],
      [22, bytes.length, 4],
      [26, name.length],
    ]
    local.push(header(30, [[0, 0x04034b50, 4], ...attributes]), name, bytes)
    index.push(
      header(46, [
        [0, 0x02014b50, 4],
        [4, 20],
        ...attributes.map(([n, v, w]) => [n + 2, v, w]),
        [42, pos, 4],
      ]),
      name,
    )
    pos += 30 + name.length + bytes.length
    size += 46 + name.length
    if (pos + size > 200 * 1024 * 1024) throw Error('导出超过 200 MB，请减少任务数')
  }
  write(entry)
  const count = index.length / 2
  if (!count || count > 65535) throw Error('请选择 1 到 21845 项任务')
  return finish()
  function finish() {
    const end = header(22, [
      [0, 0x06054b50, 4],
      [8, count],
      [10, count],
      [12, size, 4],
      [16, pos, 4],
    ])
    return new Blob([...local, ...index, end], { type: 'application/zip' })
  }
}
export function prototypeArchive(document, files, pages = []) {
  return makeZip((entry) => {
    entry('index.html', document)
    pages.forEach((page,index)=>entry('page-'+(index+1)+'.html',page))
    for (const [path, text] of Object.entries(files)) {
      if (
        path.length > 180 ||
        !path
          .split('/')
          .every(
            (part) =>
              /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(part) &&
              !part.endsWith('.') &&
              !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
          )
      )
        throw Error('无效文档路径')
      entry('source/' + path + '.txt', text)
    }
  })
}
export function proposalArchive(snap) {
  return makeZip((entry) => {
    entry('snapshot.json', snap)
    for (const [key, text] of Object.entries(snap.documents || {})) {
      if (!key.split('/').every((part) => /^[a-zA-Z0-9_-]+(?:\.md)?$/.test(part))) throw Error('无效文档路径')
      entry(key, text)
    }
    if (snap.prototype) entry('prototype.html.txt', snap.prototype)
  })
}
export function archive(tasks) {
  return makeZip((entry) => {
    for (const t of tasks) {
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(t.id)) throw Error('无效任务编号')
      const {
        id,
        title,
        origin,
        stage,
        branch,
        base,
        sha,
        goal,
        plan,
        steps,
        command,
        review,
        passed,
        isolatedPass,
        integratedPass,
        browserPass,
        problem,
        created,
        updated,
      } = t
      const events = (t.events || []).map(({ at, text, actorId, attemptId }, i) => ({
        seq: i + 1,
        at,
        text,
        actorId,
        attemptId,
      }))
      const executions = new Map()
      for (const row of t.modelActivity || []) {
        if (!executions.has(row.actorId))
          executions.set(row.actorId, {
            id: row.actorId,
            actorId: row.actorId,
            actor: row.actor,
            attempts: [],
          })
        executions.get(row.actorId).attempts.push(row.id)
      }
      for (const file of t.files || []) {
        if (
          !/^(attachments|artifacts|reports)\//.test(file.path) ||
          !file.path.split('/').every((s) => s.length > 0 && !s.startsWith('.') && !/[\\:\x00-\x1f]/.test(s))
        )
          throw Error('材料路径不安全')
        const raw = atob(file.data)
        const bytes = new Uint8Array(raw.length)
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
        entry(id + '/' + file.path, bytes)
      }
      if (t.missing) entry(id + '/missing-files.txt', t.missing)
      if (t.previewDocument) entry(id + '/prototypes/1/index.html', t.previewDocument)
      entry(id + '/task.json', {
        attachments: t.attachments,
        prototypes: t.prototypes,
        tags: t.tags,
        deliveries: t.deliveries,
        executions: [...executions.values()],
        id,
        title,
        origin,
        stage,
        branch,
        base,
        sha,
        goal,
        plan,
        steps,
        command,
        review,
        passed,
        isolatedPass,
        integratedPass,
        browserPass,
        problem,
        created,
        updated,
        events,
      })
      entry(
        id + '/messages.json',
        (t.chat || []).map(({ id, at, by, body, material, files }) => ({
          id,
          at,
          by,
          body,
          attachments: files || material?.map((f) => f.name),
        })),
      )
      entry(id + '/monitor.json', {
        id,
        phase: t.busy,
        paused: t.paused,
        workers: t.workers,
        tokens: t.tokens,
        usage: t.usage,
        modelActivity: t.modelActivity,
        updated,
      })
    }
  })
}
export function download(blob, name) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
