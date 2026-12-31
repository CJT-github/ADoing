import React from 'react'

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((s) => s.trim().replace(/\\\|/g, '|'))

// Keep all input as React text. Never interpret raw HTML from a conversation.
export function Message({ body }) {
  const lines = body.split(/\r?\n/)
  const blocks = []
  let start = 0,
    fence = ''
  const flush = (end) => {
    if (end > start)
      blocks.push(
        <p style={{ whiteSpace: 'pre-wrap' }} key={start}>
          {lines.slice(start, end).join('\n')}
        </p>,
      )
  }
  for (let i = 0; i < lines.length; i++) {
    const marker = lines[i].trimStart().slice(0, 3)
    if (fence) {
      if (marker === fence) fence = ''
      continue
    }
    if (marker === '~~~' || marker === '```') {
      fence = marker
      continue
    }
    if (!lines[i].includes('|') || !lines[i + 1]?.includes('|')) continue
    const header = cells(lines[i]),
      sep = cells(lines[i + 1])
    if (header.length !== sep.length || !sep.every((s) => /^:?-{3,}:?$/.test(s))) continue
    flush(i)
    const align = sep.map((s) => (s.endsWith(':') ? (s.startsWith(':') ? 'center' : 'right') : 'left'))
    const rows = []
    const first = i
    i += 1
    while (lines[i + 1]?.includes('|')) {
      const data = cells(lines[i + 1])
      if (data.length !== header.length) break
      rows.push(data)
      i++
    }
    blocks.push(
      <div key={first} style={{ overflowX: 'auto' }}>
        <table className="chat-table">
          <thead>
            <tr>
              {header.map((s, k) => (
                <th key={k} style={{ textAlign: align[k] }}>
                  {s}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, n) => (
              <tr key={n}>
                {row.map((s, k) => (
                  <td style={{ textAlign: align[k] }} key={k}>
                    {s}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    )
    start = i + 1
  }
  flush(lines.length)
  return blocks
}
