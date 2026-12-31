import React, { useContext, useRef, useState } from 'react'
import { Alert, Button, Input, Modal, Popconfirm, Space, Select, Checkbox, Empty } from 'antd'
import { FolderOpenOutlined, PlusOutlined, DeleteOutlined } from '@ant-design/icons'
import { Context, api } from './shared'
import { tr } from './language'
import { download } from './records.mjs'

const main = 'SKILL.md'
const mb = 1024 * 1024

function encode(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(Error(tr('读取失败')))
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.readAsDataURL(file)
  })
}

export function ImportSkill() {
  const { run, message } = useContext(Context)
  const picker = useRef(null)
  const [busy, setBusy] = useState(false)
  async function submit(event) {
    const input = Array.from(event.target.files)
    event.target.value = ''
    if (!input.length || busy) return
    setBusy(true)
    try {
      const name = input[0].webkitRelativePath.split('/')[0]
      if (!input.some((f) => f.webkitRelativePath === name + '/' + main))
        throw Error(tr('根目录缺少 SKILL.md'))
      if (input.some((f) => f.size > 5 * mb)) throw Error(tr('单个文件不能超过 5 MiB'))
      if (input.reduce((sum, f) => sum + f.size, 0) > 12 * mb) throw Error(tr('技能目录不能超过 12 MiB'))
      if (input.length > 2048) throw Error(tr('技能文件数量超限'))
      const files = []
      for (const file of input) {
        if (!file.webkitRelativePath.startsWith(name + '/')) throw Error(tr('文件路径无效或重复'))
        files.push({ path: file.webkitRelativePath.slice(name.length + 1), data: await encode(file) })
      }
      if (new Blob([JSON.stringify({ name, files, op: 'importSkill' })]).size > 16 * mb)
        throw Error(tr('目录请求过大'))
      await run('importSkill', { name, files }, tr('已导入全局技能，默认关闭'))
    } catch (err) {
      message.error(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <input hidden type="file" ref={picker} webkitdirectory="" multiple onChange={submit} />
      <Button icon={<FolderOpenOutlined />} loading={busy} onClick={() => picker.current.click()}>
        {tr('导入技能目录')}
      </Button>
    </>
  )
}

function FileList({ paths, selected, select, remove, add, prefix = '' }) {
  const items = new Map()
  for (const path of paths) {
    const rest = path.slice(prefix.length)
    const name = rest.split('/')[0]
    if (!items.has(name)) items.set(name, [])
    if (rest.includes('/')) items.get(name).push(path)
  }
  return Array.from(items, ([name, children]) => {
    const path = prefix + name
    const tools = add && (
      <Space size={0}>
        {!!children.length && (
          <Button
            size="small"
            type="text"
            icon={<PlusOutlined />}
            aria-label={tr('新增文件') + ' ' + path}
            onClick={() => add(path + '/')}
          />
        )}
        {path !== main && (
          <Popconfirm
            title={tr('删除此项和其中的全部内容？')}
            description={path}
            onConfirm={() => remove(path)}
          >
            <Button type="text" size="small" aria-label={tr('删除') + ' ' + path} icon={<DeleteOutlined />} />
          </Popconfirm>
        )}
      </Space>
    )
    return children.length ? (
      <details key={path}>
        <summary>
          <span>{name}</span>
        </summary>
        <div className="skill-subtree">
          {tools}
          <FileList paths={children} prefix={path + '/'} {...{ selected, select, remove, add }} />
        </div>
      </details>
    ) : (
      <div className="skill-file-row" key={path}>
        <button type="button" aria-current={selected === path} onClick={() => select(path)}>
          {name}
        </button>
        {tools}
      </div>
    )
  })
}

export function SkillFiles({ initial, close, drafts, readOnly = false }) {
  const { run } = useContext(Context)
  const [item, setItem] = useState(initial)
  const [path, setPath] = useState(main)
  const [data, show] = useState(initial.external ? null : { text: initial.body })
  const [failure, fail] = useState('')
  const [saving, wait] = useState(false)
  const [adding, add] = useState(null)
  const seq = useRef(0)
  const version = { id: item.id, revision: item.revision }
  const paths = [main, ...(item.files || []).map((f) => f.path)]
  const [draft, edit] = useState(drafts.get(main)?.text ?? initial.body)

  React.useEffect(() => {
    if (initial.external) select(main, initial)
    return () => {seq.current++}
  }, [initial.id])
  async function select(next, source = item) {
    const serial = ++seq.current
    setPath(next)
    fail('')
    show(null)
    const cached = drafts.get(next)
    if (cached) {
      edit(cached.text)
      show({ text: cached.text })
      return
    }
    try {
      const result =
        next === main && !source.external
          ? { text: source.body }
          : await api('skillFile', { id: source.id, revision: source.revision, path: next })
      if (serial !== seq.current) return
      if (source.external) setItem({...source, files:result.files})
      show(result)
      edit(result.text ?? '')
    } catch (err) {
      if (serial === seq.current) fail(err.message)
    }
  }

  async function update(op, target, text) {
    if (saving) return
    wait(true)
    try {
      const create = adding !== null && op === 'saveSkillFile'
      const row = await run(
        op,
        {
          ...version,
          path: target,
          text,
          create,
          revision: drafts.get(target)?.revision ?? version.revision,
        },
        tr(op === 'removeSkillFile' ? '已删除' : '文件已保存'),
      )
      if (!row) return
      for (const [key, entry] of drafts) {
        if (key === target || key.startsWith(target + '/')) drafts.delete(key)
        else if (entry.revision === version.revision) entry.revision = row.revision
      }
      setItem(row)
      add(null)
      await select(
        op === 'removeSkillFile' ? (path === target || path.startsWith(target + '/') ? main : path) : target,
        row,
      )
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      open
      title={item.name}
      onCancel={close}
      keyboard={!saving}
      closable={!saving}
      maskClosable={!saving}
      footer={null}
      width={840}
      centered
    >
      <div className="skill-browser" data-files-editor="">
        <fieldset disabled={saving}>
          {!readOnly && (
            <Button icon={<PlusOutlined />} size="small" onClick={() => add('')}>
              {tr('新增文件')}
            </Button>
          )}
          <FileList
            paths={paths}
            selected={path}
            select={select}
            add={readOnly ? null : add}
            remove={(target) => update('removeSkillFile', target)}
          />
        </fieldset>
        <div className="skill-document">
          <strong>{path}</strong>
          {item.external && <Button size="small" onClick={()=>select(main)}>{tr('刷新')}</Button>}
          {failure ? (
            <Alert
              type="error"
              title={failure}
              action={<Button onClick={() => select(path)}>{tr('重试')}</Button>}
            />
          ) : !data ? (
            <p>{tr('读取中')}</p>
          ) : data.data !== undefined ? (
            <>
              <p>
                {tr('二进制文件，只读')} · {item.files.find((f) => f.path === path)?.size} B
              </p>
              <Button
                onClick={() =>
                  download(
                    new Blob([Uint8Array.from(atob(data.data), (c) => c.charCodeAt(0))]),
                    path.split('/').pop(),
                  )
                }
              >
                {tr('下载原文件')}
              </Button>
            </>
          ) : (
            <>
              <Input.TextArea
                readOnly={readOnly}
                value={draft}
                disabled={saving}
                aria-label={path}
                onChange={(e) => {
                  edit(e.target.value)
                  drafts.set(path, {
                    text: e.target.value,
                    revision: drafts.get(path)?.revision ?? item.revision,
                  })
                }}
              />
              {!readOnly && (
                <Space wrap>
                  <Button
                    type="primary"
                    loading={saving}
                    onClick={() => update('saveSkillFile', path, draft)}
                  >
                    {tr('保存文件')}
                  </Button>
                  {drafts.has(path) && (
                    <Button
                      disabled={saving}
                      onClick={() => {
                        drafts.delete(path)
                        select(path)
                      }}
                    >
                      {tr('放弃草稿')}
                    </Button>
                  )}
                </Space>
              )}
            </>
          )}
        </div>
      </div>
      <Modal
        open={adding !== null}
        title={tr('新增文件')}
        onCancel={() => add(null)}
        confirmLoading={saving}
        okButtonProps={{ disabled: !adding?.trim() || adding.endsWith('/') }}
        onOk={() => update('saveSkillFile', adding, '')}
      >
        <Input
          placeholder="references/example.md"
          value={adding || ''}
          onChange={(e) => add(e.target.value)}
        />
      </Modal>
    </Modal>
  )
}

export function skillSource(item) {
  const source = (item.source || '').replaceAll('\\', '/').toLowerCase()
  if (!source) return 'ADoing'
  if (source.includes('/.agents/skills/')) return 'Shared'
  if (source.includes('/.codex/skills/')) return 'Codex'
  if (source.includes('/.claude/skills/')) return 'Claude'
  return 'Universal'
}

export function SourceFilter({ value, change }) {
  return (
    <Select
      value={value}
      onChange={change}
      style={{ minWidth: 112 }}
      options={['', 'ADoing', 'Shared', 'Codex', 'Claude', 'Universal'].map((v) => ({
        value: v,
        label: v || tr('全部来源'),
      }))}
    />
  )
}

export function GlobalSources({ close }) {
  const { state, run, message } = useContext(Context)
  const [loaded] = useState(() => state.skills.filter((s) => s.external && !s.pid))
  const [selected, pick] = useState(() => loaded.map((s) => s.source))
  const [rows, list] = useState([])
  const [busy, wait] = useState(false)
  const [failed, fail] = useState(false)
  const [query, search] = useState('')
  const [source, filter] = useState('')
  const catalog = new Map(loaded.map((s) => [s.source, s]))
  for (const row of rows) catalog.set(row.source, row)
  const matches = [...catalog.values()].filter(
    (s) =>
      (!source || skillSource(s) === source) &&
      [s.name, s.source].join(' ').toLowerCase().includes(query.toLowerCase()),
  )
  const remove = loaded.filter((s) => !selected.includes(s.source))
  const add = rows.filter((s) => selected.includes(s.source) && !loaded.some((x) => x.source === s.source))
  async function scan() {
    wait(true)
    try {
      const found = await api('scan')
      const candidates = found.filter(
        (s) => !state.skills.some((x) => !x.external && !x.pid && x.source === s.source),
      )
      list(candidates)
      pick((prev) => prev.filter((key) => [...candidates, ...loaded].some((s) => s.source === key)))
      fail(false)
    } catch {
      fail(true)
    } finally {
      wait(false)
    }
  }
  React.useEffect(() => {
    scan()
  }, [])
  async function save() {
    wait(true)
    try {
      const result = await run('configureSources', {
        add,
        remove: remove.map(({ id, revision }) => ({ id, revision })),
      })
      if (result) {
        message.success(tr('已加载') + ' ' + result.added + ' · ' + tr('已取消加载') + ' ' + result.removed)
        close()
      }
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      open
      title={tr('管理全局加载')}
      width={720}
      centered
      footer={null}
      onCancel={close}
      closable={!busy}
      keyboard={!busy}
      maskClosable={!busy}
    >
      <div data-sources="">
        <p>{tr('取消加载保留源文件和项目分配。重新加载同一目录后恢复引用。')}</p>
        <Space wrap>
          <Input
            value={query}
            allowClear
            placeholder={tr('搜索名称或来源路径')}
            onChange={(e) => search(e.target.value)}
          />
          <SourceFilter value={source} change={filter} />
          <Button loading={busy} onClick={scan}>
            {tr('重新扫描')}
          </Button>
          <Button
            disabled={busy || !matches.length}
            onClick={() => pick([...new Set([...selected, ...matches.map((s) => s.source)])])}
          >
            {tr('全选筛选结果')}
          </Button>
        </Space>
        {failed && <Alert type="error" title={tr('读取失败')} />}
        <div className="skill-candidates">
          {!matches.length && !busy && (
            <Empty description={catalog.size ? tr('没有匹配结果') : tr('未发现技能')} />
          )}
          {matches.map((s) => (
            <div key={s.source} className="skill-path">
              <Checkbox
                disabled={busy}
                checked={selected.includes(s.source)}
                onChange={(e) =>
                  pick(e.target.checked ? [...selected, s.source] : selected.filter((v) => v !== s.source))
                }
              >
                <b>{s.name}</b> · {skillSource(s)}
              </Checkbox>
              <details>
                <summary>{tr('来源与路径')}</summary>
                {s.source}
                <pre className="recordText">{s.body}</pre>
              </details>
            </div>
          ))}
        </div>
        <p>
          {tr('匹配')} {matches.length} · {tr('已选')} {selected.length} · {tr('待加载')} {add.length} ·{' '}
          {tr('待取消加载')} {remove.length}
        </p>
        <Button type="primary" disabled={!add.length && !remove.length} loading={busy} onClick={save}>
          {tr('保存加载选择')}
        </Button>
      </div>
    </Modal>
  )
}
