import { MainTools } from './main-tools'
import React, { useContext, useRef, useState } from 'react'
import { Button, Input } from 'antd'
import { SendOutlined, ExpandAltOutlined, ShrinkOutlined } from '@ant-design/icons'
import { Context, api, heldFiles, keepFiles } from './shared'
import { Materials, readAttachments } from './interaction'
import { tr } from './language'

export function ChatInput({ t, pending, send, children, header, manager, manage }) {
  const { error, openPanel } = useContext(Context)
  const key = (t.main ? 'main-draft-' : 'task-draft-') + t.id
  const [body, write] = useState(() => sessionStorage.getItem(key) || '')
  const [material, setMaterial] = useState(() => heldFiles(t.id) || {})
  const [reading, wait] = useState(false)
  const [files, list] = useState([])
  const [loading, load] = useState(false)
  const [expanded, expand] = useState(false)
  const [mention, find] = useState(null)
  const [index, highlight] = useState(0)
  const input = useRef(null)
  const sending = useRef(false)
  const disabled = pending || reading
  const paths = material.paths || []
  const canSend =
    !disabled &&
    !t.paused &&
    !t.trashing &&
    (!t.busy || t.job?.op === 'chat') &&
    !!(body.trim() || material.references?.length || paths.length)
  function draft(value) {
    write(value)
    if (value) sessionStorage.setItem(key, value)
    else sessionStorage.removeItem(key)
  }
  function change(value) {
    setMaterial(value)
    keepFiles(t.id, t.pid, value)
  }
  async function upload(added) {
    if (!added.length || disabled) return
    wait(true)
    try {
      const before = material.references || []
      if (before.length + added.length > 5) throw Error(tr('单次最多 5 份附件'))
      if ([...before, ...added].reduce((sum, f) => sum + f.size, 0) > 10 * 1048576)
        throw Error(tr('附件合计不能超过 10 MiB'))
      const references = [...before, ...(await readAttachments(added, true))]
      if (input.current) change({ ...material, references })
    } catch (e) {
      error(e)
    } finally {
      wait(false)
    }
  }
  async function discover(open) {
    if (!open || loading) return
    load(true)
    try {
      list(await api('contextFiles', { pid: t.pid, id: t.id }))
    } catch (e) {
      list([])
      error(e)
    } finally {
      load(false)
    }
  }
  const options = mention
    ? files.filter((path) => !paths.includes(path) && path.toLowerCase().includes(mention.query)).slice(0, 6)
    : []
  function edit(e) {
    const { value, selectionStart: end } = e.target
    draft(value)
    const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, end))
    if (!match || paths.length >= 4) return find(null)
    if (!mention) discover(true)
    highlight(0)
    find({ query: match[1].toLowerCase(), start: end - match[1].length - 1, end })
  }
  function choose(path) {
    if (!mention || !path || disabled) return
    change({ ...material, paths: [...paths, path] })
    draft(body.slice(0, mention.start) + body.slice(mention.end))
    find(null)
    input.current?.focus()
    requestAnimationFrame(() => input.current?.setSelectionRange(mention.start, mention.start))
  }
  async function submit() {
    if (!canSend || sending.current) return
    const lookup = t.main && body.trim().match(/^\/(tasks|skills)(?:\s+(.+))?$/)
    if (lookup) {
      draft('')
      manage({ section: lookup[1], query: lookup[2] || '' })
      return
    }
    if (body.trim() === '/model') {
      draft('')
      openPanel('模型与角色')
      return
    }
    sending.current = true
    find(null)
    try {
      if (await send('chat', { pid: t.pid, body, ...material, updated: undefined })) {
        if (sessionStorage.getItem(key) === body) draft('')
        if (!heldFiles(t.id) || heldFiles(t.id) === material) change({})
      }
    } finally {
      sending.current = false
    }
  }
  function keyDown(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (mention && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      find(null)
      return
    }
    if (mention && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      if (options.length && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault()
        highlight((index + (e.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length)
        return
      }
      if ((options.length || loading) && ['Enter', 'Tab'].includes(e.key)) {
        e.preventDefault()
        if (!loading) choose(options[index])
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submit()
    }
  }
  return (
    <div
      className="compose"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        upload([...e.dataTransfer.files])
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault()
          upload([...e.clipboardData.files])
        }
      }}
    >
      {manager && (
        <MainTools
          key={t.id}
          t={t}
          manager={manager}
          close={() => manage(null)}
          useOnce={(s) => {
            change({ ...material, skill: s.id, skillRevision: s.revision ?? null })
            manage(null)
            input.current?.focus()
          }}
        />
      )}
      {header}
      <Materials
        manage={manage}
        value={material}
        change={change}
        upload={upload}
        disabled={disabled}
        files={files}
        loading={loading}
        discover={discover}
      />
      <div className="chat-entry">
        {mention && options.length > 0 && (
          <div className="chat-choices" role="listbox" aria-label={tr('工作区文件')}>
            {options.map((path, i) => (
              <button
                key={path}
                type="button"
                role="option"
                aria-selected={index === i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(path)}
              >
                {path}
              </button>
            ))}
          </div>
        )}
        <Input.TextArea
          ref={input}
          disabled={pending}
          autoSize={{ minRows: expanded ? 4 : 2, maxRows: expanded ? 12 : 5 }}
          aria-label={tr('消息')}
          placeholder={tr('输入消息，@ 引用文件，Shift + Enter 换行')}
          value={body}
          onChange={edit}
          onKeyDown={keyDown}
          onBlur={() => find(null)}
          onClick={() => find(null)}
        />
      </div>
      <div className="row">
        {children}
        <Button
          size="small"
          type="text"
          icon={expanded ? <ShrinkOutlined /> : <ExpandAltOutlined />}
          aria-label={expanded ? tr('收起输入框') : tr('展开输入框')}
          onClick={() => {
            expand(!expanded)
            input.current?.focus()
          }}
        />
        <Button type="primary" icon={<SendOutlined />} disabled={!canSend} onClick={submit}>
          {t.busy ? tr('排队发送') : tr('发送')}
        </Button>
      </div>
    </div>
  )
}
