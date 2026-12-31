import { tr } from './language'
import { invoke } from '@tauri-apps/api/core'
import { Context, native, api, when } from './shared'
import { download, prototypeArchive } from './records.mjs'
import { Message } from './markdown'
import React, { useMemo, useState } from 'react'
import { Button, Modal, Segmented, Space, Select, Alert } from 'antd'

// Use an inert template, an explicit presentation-only vocabulary and an empty
// iframe sandbox. A generated design never runs with desktop permissions.
const tags = new Set(
  'style div section label button main header footer aside article nav strong em h1 h2 h3 h4 h5 p span b small br hr ul ol li pre code table tr th td thead tbody details summary input select option textarea progress i fieldset legend'.split(
    ' ',
  ),
)
const attrs = new Set(
  'class style id type name value checked disabled selected for placeholder open min max title rows'.split(
    ' ',
  ),
)
function unpack(source) {
  if (source?.startsWith('{')) {
    try {
      const bundle = JSON.parse(source)
      if (bundle.format === 'adoing-v1' && typeof bundle.files?.['index.html'] === 'string') return bundle
    } catch {
      /* Legacy plain HTML */
    }
  }
  return { files: { 'index.html': source } }
}
function pages(files) {
  return [
    'index.html',
    ...Object.keys(files).filter((path) => path.endsWith('.html') && path !== 'index.html'),
  ]
}

function Views({ files, page, change }) {
  const paths = pages(files)
  if (paths.length < 2) return null
  return (
    <Space wrap size={4} role="group" aria-label={tr('原型页面')}>
      {paths.map((path) => (
        <Button
          size="small"
          key={path}
          aria-pressed={page === path}
          type={page === path ? 'primary' : 'default'}
          onClick={() => change(path)}
        >
          {path}
        </Button>
      ))}
    </Space>
  )
}

// The model supplies plain labels only. Draw the arrows and geometry locally.
function flowDocument(raw) {
  const steps = JSON.parse(raw)
  const height = steps.length * 86 + 16
  const shapes = steps.map((label, i) => {
    const y = 16 + i * 86
    const last = i === steps.length - 1
    const text = document.createElement('span')
    text.textContent = label
    return `<g transform="translate(16 ${y})">
      <rect width="540" height="54" rx="12" fill="${last ? '#116556' : '#f1f6f5'}"/>
      <circle cx="28" cy="27" r="15" fill="${last ? '#fff' : '#d2e9e3'}"/>
      <text x="28" y="32" font-size="14" text-anchor="middle" fill="#116556">${i+1}</text>
      <text x="57" y="33" font-size="17" fill="${last ? '#fff' : '#153832'}">${text.innerHTML}</text>
      ${last ? '' : '<path d="M270 56v25m-6-7 6 7 6-7" fill="none" stroke="#428479" stroke-width="2"/>'}
    </g>`
  }).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="572" height="${height}" viewBox="0 0 572 ${height}" font-family="system-ui,sans-serif">${shapes}</svg>`
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>body{margin:0}img{width:100vw;height:100vh;object-fit:contain}</style><img alt="Flow" src="data:image/svg+xml,${encodeURIComponent(svg)}">`
}

export function documentFor(source, page = 'index.html', offline = false) {
  const { files, kind } = unpack(source)
  if (kind === 'diagram') return flowDocument(files['steps.json'])
  const template = document.createElement('template')
  template.innerHTML = files[page]
  for (const el of template.content.querySelectorAll('*')) {
    if (el.localName === 'img' && el.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      const path =
        page.slice(0, page.lastIndexOf('/') + 1) + (el.getAttribute('src')?.replace(/^\.\//, '') || '')
      const url = files[path]
      if (typeof url === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(url)) {
        const alt = el.getAttribute('alt') || ''
        for (const attr of [...el.attributes]) el.removeAttribute(attr.name)
        el.setAttribute('src', url)
        el.setAttribute('alt', alt)
        continue
      }
    }
    if (
      !tags.has(el.localName) ||
      el.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      (el.localName === 'input' &&
        !['text', 'checkbox', 'radio', 'range', 'number', 'button'].includes(el.type))
    ) {
      el.remove()
      continue
    }
    for (const attr of [...el.attributes]) if (!attrs.has(attr.name)) el.removeAttribute(attr.name)
  }
  const css = Object.keys(files)
    .filter((path) => path.endsWith('.css'))
    .sort()
    .map((path) => files[path].replaceAll('<', '\\3C '))
    .join('\n')
  const nav = document.createElement('nav')
  if (offline && pages(files).length > 1) {
    pages(files).forEach((path, i) => {
      const link = document.createElement('a')
      link.href = i ? 'page-' + i + '.html' : 'index.html'
      link.textContent = path
      nav.append(link, ' ')
    })
  }
  return (
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>body{font:14px system-ui;padding:12px;color:#141414}img{max-width:100%;height:auto}\n${css}</style>` +
    (nav.childElementCount ? nav.outerHTML : '') +
    template.innerHTML
  )
}

export function Prototype({ html, refresh, controls, variants, description, onReturn }) {
  const { error } = React.useContext(Context)
  const [code, mode] = useState('效果')
  const [large, expand] = useState(false)
  const [path, show] = useState('index.html')
  const [view, select] = useState('index.html')
  const [reload, reset] = useState(0)
  const [failed, fail] = useState('')
  const bundle = useMemo(() => unpack(html), [html])
  const files = bundle.files
  const page = pages(files).includes(view) ? view : 'index.html'
  const file = code === '源码' && Object.hasOwn(files, path) ? path : page
  const doc = useMemo(() => documentFor(html, page), [html, page])
  const tools = (
    <Space wrap size="small">
      <Segmented
        options={['效果', '源码'].map((value) => ({ value, label: tr(value) }))}
        value={code}
        onChange={(v) => {
          mode(v)
          if (v === '源码') show(bundle.kind === 'diagram' ? 'steps.json' : page)
        }}
      />
      {code === '效果' && <Views files={files} page={page} change={select} />}
      {code === '源码' && (
        <Select
          style={{ minWidth: 140 }}
          value={file}
          options={Object.keys(files).map((value) => ({ value, label: value }))}
          onChange={show}
        />
      )}
      <Button
        size="small"
        onClick={() => {
          fail('')
          reset((n) => n + 1)
          refresh?.()
        }}
      >
        {tr('刷新')}
      </Button>
      <Button
        size="small"
        onClick={() => {
          try {
            const docs = pages(files).map((path) => documentFor(html, path, true))
            download(prototypeArchive(docs[0], files, docs.slice(1)), 'ADoing-prototype.zip')
            fail('')
          } catch (e) {
            fail(tr(e.message))
          }
        }}
      >
        {tr('导出 ZIP')}
      </Button>
    </Space>
  )
  const display = (full) => (
    <>
      {failed && <Alert type="error" title={failed} />}
      {bundle.version && (
        <small style={{ display: 'block', overflowWrap: 'anywhere', margin: '6px 0' }}>
          {bundle.name} · v{bundle.revision} · {when(bundle.at)} · {bundle.session}/{bundle.message}/
          {bundle.version}/{file}
        </small>
      )}
      {code === '源码' ? (
        <pre className="source">{files[file]}</pre>
      ) : (
        <iframe
          key={(bundle.version || 'html') + '-' + page + '-' + reload}
          sandbox=""
          referrerPolicy="no-referrer"
          title={tr('原型预览')}
          style={{ height: full ? '68vh' : 315, width: '100%', border: '1px solid #ddd', borderRadius: 8 }}
          srcDoc={doc}
        />
      )}
    </>
  )
  return (
    <div>
      <Space wrap style={{ marginBottom: 8 }}>
        {tools}
        <Button onClick={() => expand(true)}>{tr('放大预览')}</Button>
        {bundle.kind === 'diagram' ? <Button onClick={() =>
          separate(html, page, variants, description, () => onReturn?.()).catch(error)
        }>{tr('在新窗口打开')}</Button> : <small>{tr('仅 HTML 与 CSS')}</small>}
      </Space>
      {display(false)}
      <Modal
        open={large}
        width="90vw"
        footer={null}
        title={
          <Space>
            {tr('预览方案')}
            <Button
              size="small"
              onClick={() =>
                separate(html, page, variants, description, () => {
                  expand(false)
                  onReturn?.()
                }).catch(error)
              }
            >
              {tr('在新窗口打开')}
            </Button>
          </Space>
        }
        onCancel={() => expand(false)}
        destroyOnHidden
      >
        {controls}
        {tools}
        {display(true)}
      </Modal>
    </div>
  )
}

function DesignCard({ t, m, choose }) {
  const [index, pick] = useState(0)
  const [loaded, set] = useState(null)
  const [visible, show] = useState(false)
  const [nonce, retry] = useState(0)
  const ref = React.useRef(null)
  const item = m.designs[index] || m.designs[0]
  React.useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        show(true)
        observer.disconnect()
      }
    })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  React.useEffect(() => {
    if (!visible) return
    let active = true
    const version = item.version
    api('prototype', { id: t.id, pid: t.pid, message: m.id, version }).then(
      (source) => {
        if (active) set({ version, source })
      },
      (err) => {
        if (active) set({ version, error: String(err.message || err) })
      },
    )
    return () => {
      active = false
    }
  }, [visible, item.version, nonce, t.id, t.pid, m.id])
  const ready = loaded?.version === item.version
  const refresh = () => retry((n) => n + 1)
  const controls = (
    <Space wrap style={{ marginBottom: 8 }}>
      {m.designs.map((design, i) => (
        <Button key={design.version} type={i === index ? 'primary' : 'default'} onClick={() => pick(i)}>
          {design.name || tr('方案') + ' ' + (i + 1)} · v{design.revision}
        </Button>
      ))}
      <Button disabled={!ready || !loaded.source} onClick={() => choose(loaded.source)}>
        {tr('选入提案')}
      </Button>
    </Space>
  )
  return (
    <div ref={ref} data-prototype-card="">
      {controls}
      {ready && loaded.error ? (
        <Alert type="error" title={loaded.error} action={<Button onClick={refresh}>{tr('刷新')}</Button>} />
      ) : loaded?.source ? (
        <div hidden={!ready}>
          <Prototype
            html={loaded.source}
            refresh={refresh}
            controls={controls}
            description={m.body}
            onReturn={() => ref.current?.closest('.thread')?.querySelector('.compose textarea')?.focus()}
            variants={async () =>
              Promise.all(
                m.designs.map((design) =>
                  api('prototype', {
                    id: t.id,
                    pid: t.pid,
                    message: m.id,
                    version: design.version,
                  }),
                ),
              )
            }
          />
        </div>
      ) : null}
      {!ready && <p role="status">{tr('正在加载原型')}</p>}
    </div>
  )
}

export function Response({ body, choose, t, m }) {
  const alternatives = [...body.matchAll(/`{3}html\s*\n([\s\S]*?)`{3}/gi)]
    .map((x) => x[1].trim())
    .filter((x) => x && x.length < 90000)
  const [index, pick] = useState(0)
  if (m?.designs?.length)
    return (
      <>
        {body && <Message body={body} />}
        <DesignCard t={t} m={m} choose={choose} />
      </>
    )
  if (!alternatives.length) return <Message body={body} />
  return (
    <div>
      <Message body={body.replace(/`{3}html\s*\n[\s\S]*?`{3}/gi, '')} />
      <Space wrap style={{ marginBottom: 10 }}>
        {alternatives.map((html, i) => (
          <Button key={i} type={i === index ? 'primary' : 'default'} onClick={() => pick(i)}>
            {tr('方案')} {i + 1}
          </Button>
        ))}
        <Button onClick={() => choose(alternatives[index])}>{tr('选入提案')}</Button>
      </Space>
      <Prototype html={alternatives[index]} />
    </div>
  )
}

// Only the opener has session access. A random one-use channel hands off the
// visible card, never the service URL, project data, or a general request relay.
async function separate(html, page, variants, description, onReturn) {
  const key = crypto.randomUUID()
  const channel = new BroadcastChannel('sample-' + key)
  let sent = false
  let timer
  function close() {
    clearTimeout(timer)
    channel.close()
    window.removeEventListener('pagehide', close)
  }
  window.addEventListener('pagehide', close)
  timer = setTimeout(close, 20000)
  channel.onmessage = async ({ data }) => {
    if (data === 'return' && sent) {
      window.focus()
      onReturn()
      close()
    } else if (data === 'closed') close()
    else if (data === 'ready' && !sent) {
      sent = true
      try {
        const sources = variants ? await variants() : [html]
        const index = sources.indexOf(html)
        if (index < 0) throw Error('stale')
        channel.postMessage({
          sources,
          index,
          page,
          description: description?.slice(0, 4000) || '',
          chat: !!variants,
        })
        clearTimeout(timer)
        timer = setTimeout(close, 3600000)
      } catch {
        try {
          channel.postMessage('unavailable')
        } finally {
          close()
        }
      }
    }
  }
  try {
    if (native) await invoke('sample_window', { key })
    else {
      const popup = window.open('/?sample=' + key, '_blank')
      if (!popup) throw Error(tr('请允许当前页面打开预览窗口'))
      popup.opener = null
    }
  } catch (err) {
    close()
    throw err
  }
}

export function SampleWindow({ id }) {
  const [sample, load] = useState(null)
  const [expired, expire] = useState(false)
  const [expanded, expand] = useState(true)
  const [details, toggle] = useState(false)
  const channelRef = React.useRef(null)
  React.useEffect(() => {
    const channel = new BroadcastChannel('sample-' + id)
    channelRef.current = channel
    const timeout = setTimeout(() => {
      expire(true)
      channel.close()
    }, 20000)
    channel.onmessage = ({ data }) => {
      clearTimeout(timeout)
      channel.onmessage = null
      if (
        !Array.isArray(data?.sources) ||
        !data.sources.length ||
        data.sources.length > 8 ||
        !data.sources.every((s) => typeof s === 'string' && s.length <= 320000) ||
        !Number.isInteger(data.index) ||
        !data.sources[data.index] ||
        typeof data.description !== 'string'
      ) {
        expire(true)
        channel.close()
        return
      }
      load(data)
    }
    const escape = (e) => {
      if (e.key === 'Escape') expand(false)
    }
    const closed = () => {
      if (!channel.onmessage) channel.postMessage('closed')
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('pagehide', closed)
    channel.postMessage('ready')
    return () => {
      clearTimeout(timeout)
      channel.close()
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pagehide', closed)
    }
  }, [id])
  const source = sample?.sources[sample.index]
  const bundle = useMemo(() => unpack(source), [source])
  const page = pages(bundle.files).includes(sample?.page) ? sample.page : 'index.html'
  const doc = useMemo(() => (source ? documentFor(source, page) : ''), [source, page])
  if (!sample)
    return (
      <p>{expired ? tr('此会话的预览不可用') : tr('等待原型。如果原窗口已关闭，请在会话中重新打开。')}</p>
    )
  return (
    <>
      <iframe
        key={sample.index + page}
        title={tr('独立原型预览')}
        sandbox=""
        referrerPolicy="no-referrer"
        style={{ position: 'fixed', inset: 0, height: '100vh', width: '100vw', border: 'none' }}
        srcDoc={doc}
      />
      <div className="sample-tools">
        <Button type="text" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {tr('预览工具')} {expanded ? '−' : '+'}
        </Button>
        {expanded && (
          <div className="sample-options">
            <Space wrap>
              {sample.sources.map((s, index) => {
                const design = unpack(s)
                return (
                  <Button
                    key={index}
                    size="small"
                    type={sample.index === index ? 'primary' : 'default'}
                    onClick={() => load({ ...sample, index, page })}
                  >
                    {design.name || tr('方案') + ' ' + (index + 1)}
                    {design.revision ? ' · v' + design.revision : ''}
                  </Button>
                )
              })}
            </Space>
            <Views files={bundle.files} page={page} change={(page) => load({ ...sample, page })} />
            <Space wrap>
              <Button size="small" onClick={() => toggle(!details)}>
                {details ? tr('收起说明') : tr('查看说明')}
              </Button>
              <Button
                size="small"
                onClick={() => {
                  channelRef.current.postMessage('return')
                  window.close()
                }}
              >
                {sample.chat ? tr('返回对话') : tr('返回原窗口')}
              </Button>
            </Space>
            {details && (
              <p>
                {sample.description || tr('仅 HTML 与 CSS')}
                <br />
                {page}
              </p>
            )}
          </div>
        )}
      </div>
    </>
  )
}
