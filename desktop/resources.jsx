import { tr } from './language'
import React, { useState, useContext, useEffect, useRef } from 'react'
import {
  Button,
  Checkbox,
  Input,
  Modal,
  Space,
  Segmented,
  Tag,
  Select,
  Empty,
  Tree,
  Popconfirm,
  Typography,
} from 'antd'
import { Task } from './task'
import { Context, api, roles, when, Field, stages, elapsedOf, duration, LiveLine } from './shared'

function tree(paths, ignored = new Set()) {
  const root = []
  const dirs = new Map()
  for (const path of paths) {
    const parts = path.split('/')
    let list = root,
      prefix = ''
    for (const name of parts.slice(0, -1)) {
      prefix += name + '/'
      if (!dirs.has(prefix)) {
        const dim = ignored.has(prefix)
        const note = tr('Git 忽略的目录（含已跟踪文件）')
        const entry = {
          key: prefix,
          title: dim ? (
            <span className="ignoredDir" data-ignored="" title={note} aria-label={name + ' · ' + note}>
              {name}
            </span>
          ) : (
            name
          ),
          children: [],
          selectable: false,
        }
        list.push(entry)
        dirs.set(prefix, entry)
      }
      list = dirs.get(prefix).children
    }
    list.push({ key: path, title: parts.at(-1), isLeaf: true })
  }
  return root
}
export function Files() {
  const { project, error } = useContext(Context)
  const [paths, list] = useState([])
  const [ignored, dim] = useState(new Set())
  const [q, search] = useState('')
  const [path, pick] = useState('')
  const [text, show] = useState('')
  const [version, reload] = useState(0)
  const [expanded, expand] = useState([])
  const [cursor, move] = useState(-1)
  const directory = useRef(null)
  const savedTop = useRef(0)
  useEffect(() => {
    if (!q && directory.current) directory.current.scrollTop = savedTop.current
  }, [q])
  useEffect(() => {
    if (q && cursor >= 0)
      directory.current
        ?.querySelectorAll('.ant-tree-treenode:not(.ant-tree-treenode-hidden)')
        [cursor]?.scrollIntoView({ block: 'nearest' })
  }, [cursor, q])
  const entries = React.useMemo(
    () =>
      q
        ? paths
            .filter((p) => p.toLowerCase().includes(q.toLowerCase()))
            .slice(0, 500)
            .map((p) => ({ key: p, title: p, isLeaf: true }))
        : tree(paths, ignored),
    [q, paths, ignored],
  )
  useEffect(() => {
    let live = true
    api('fileList', { pid: project.id })
      .then((rows) => {
        if (!live) return
        list(rows.files || rows)
        dim(new Set(rows.ignored || []))
      })
      .catch(error)
    return () => {
      live = false
    }
  }, [version])
  useEffect(() => {
    if (!path) return
    let live = true
    show(tr('正在读取…'))
    api('readFile', { pid: project.id, path })
      .then((s) => live && show(s))
      .catch((e) => live && show(String(e)))
    return () => {
      live = false
    }
  }, [path, version])
  return (
    <div className="dialogues files">
      <div className="sessions" ref={directory}>
        <Input.Search
          placeholder={tr('按路径查找')}
          value={q}
          allowClear
          onChange={(e) => {
            if (!q) savedTop.current = directory.current.scrollTop
            move(-1)
            search(e.target.value)
          }}
          onKeyDown={(e) => {
            if (!q || !entries.length || e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              pick(entries[Math.max(cursor, 0)].key)
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              move((i) => Math.max(0, Math.min(entries.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))))
            }
          }}
        />
        <div className="row">
          <small>
            {q
              ? entries.length === 500
                ? tr('前 500 项')
                : entries.length + ' ' + tr('个结果')
              : paths.length + ' ' + tr('个文件') + (paths.length === 50000 ? tr('（已达上限）') : '')}
          </small>
          <Button size="small" onClick={() => reload((v) => v + 1)}>
            {tr('刷新')}
          </Button>
        </div>
        <Tree.DirectoryTree
          treeData={entries}
          expandedKeys={expanded}
          onExpand={expand}
          selectedKeys={[q && entries[cursor] ? entries[cursor].key : path]}
          onSelect={(_, info) => {
            if (info.node.isLeaf) {
              move(-1)
              pick(info.node.key)
            }
          }}
        />
      </div>
      {path ? (
        <div className="thread">
          <div className="row">
            <b className="truncate" title={path}>
              {path}
            </b>
            <Tag>{tr('只读')}</Tag>
            <Button size="small" className="compact-only" onClick={() => pick('')}>
              {tr('返回目录')}
            </Button>
          </div>
          <pre className="source">{text}</pre>
        </div>
      ) : (
        <div className="centered">
          <Empty description={tr('选择文件预览 UTF-8 原文，最大 1 MiB')} />
        </div>
      )}
    </div>
  )
}

const noteKinds = { preference: '偏好', decision: '决定', reference: '参考资料' }
const noteOptions = () => Object.entries(noteKinds).map(([value, label]) => ({ value, label: tr(label) }))
export function Memory() {
  const { project, state, run, modal } = useContext(Context)
  const [q, filter] = useState('')
  const [scope, setScope] = useState('all')
  const [kind, type] = useState('all')
  const [editing, show] = useState(false)
  const [role, pick] = useState('plan')
  const [draft, edit] = useState(null)
  const notes = (state.notes || []).filter(
    (n) =>
      (!n.pid || n.pid === project.id) &&
      n.role === role &&
      (kind === 'all' || (n.kind || 'preference') === kind) &&
      (scope === 'all' || (scope === 'local') === !!n.pid) &&
      (n.title + n.body).toLowerCase().includes(q.toLowerCase()),
  )
  const select = async (n) => {
    if (n.id && n.id === draft?.id) {
      show(true)
      return
    }
    if (draft?.dirty && !(await modal.confirm({ title: tr('放弃尚未保存的记忆？') }))) return
    edit(n)
    show(true)
  }
  const save = async () => {
    const next = await run('note', draft, tr('记忆已保存'))
    if (next) edit(next)
  }
  return (
    <>
      <div className="row note-header">
        <Segmented
          options={Object.entries(roles).map(([value, label]) => ({ value, label }))}
          value={role}
          onChange={async (r) => {
            if (draft?.dirty && !(await modal.confirm({ title: tr('放弃尚未保存的记忆？') }))) return
            pick(r)
            show(false)
            edit(null)
          }}
        />
        <div className="spacer" />
        {draft && (
          <Button className="note-back" onClick={() => show(!editing)}>
            {tr(editing ? '返回列表' : '返回编辑')}
          </Button>
        )}
        {draft && (
          <Space>
            <Button type="primary" disabled={!draft.title.trim() || !draft.body.trim()} onClick={save}>
              {tr('保存记忆')}
            </Button>
            {draft.id && (
              <Popconfirm
                title={tr('删除这条记忆？')}
                onConfirm={async () => {
                  if (await run('deleteNote', draft)) {
                    edit(null)
                    show(false)
                  }
                }}
              >
                <Button>{tr('删除')}</Button>
              </Popconfirm>
            )}
          </Space>
        )}
        <Button
          type="primary"
          onClick={() =>
            select({
              role,
              kind: kind === 'all' ? 'preference' : kind,
              pid: scope === 'global' ? '' : project.id,
              title: '',
              body: '',
            })
          }
        >
          {tr('新建记忆')}
        </Button>
      </div>
      <div className={'dialogues memories' + (editing ? ' editing' : '')}>
        <div className="sessions">
          <Input
            allowClear
            value={q}
            onChange={(e) => filter(e.target.value)}
            placeholder={tr('搜索标题或正文')}
          />
          <Segmented
            value={scope}
            onChange={setScope}
            options={[
              { label: tr('全部'), value: 'all' },
              { label: tr('项目'), value: 'local' },
              { label: tr('全局'), value: 'global' },
            ]}
          />
          <Select
            aria-label={tr('按类型筛选')}
            style={{ width: '100%' }}
            value={kind}
            onChange={type}
            options={[{ label: tr('全部类型'), value: 'all' }, ...noteOptions()]}
          />
          {notes.map((n) => (
            <button className={draft?.id === n.id ? 'current' : ''} key={n.id} onClick={() => select(n)}>
              <b>{n.title}</b>
              <small>
                {n.pid ? tr('项目') : tr('全局')} · {tr(noteKinds[n.kind || 'preference'])} ·{' '}
                {when(n.updated)}
              </small>
            </button>
          ))}
        </div>
        {draft ? (
          <div className="transcript">
            <Field label={tr('作用范围')}>
              <Segmented
                disabled={!!draft.id}
                value={draft.pid}
                onChange={(pid) => edit({ ...draft, pid, dirty: true })}
                options={[
                  { value: project.id, label: tr('当前项目') },
                  { value: '', label: tr('全部项目') },
                ]}
              />
            </Field>
            <Field label={tr('记忆类型')}>
              <Select
                aria-label={tr('记忆类型')}
                value={draft.kind || 'preference'}
                onChange={(kind) => edit({ ...draft, kind, dirty: true })}
                options={noteOptions()}
              />
            </Field>
            <Field label={tr('记忆标题')}>
              <Input
                maxLength={120}
                value={draft.title}
                onChange={(e) => edit({ ...draft, title: e.target.value, dirty: true })}
              />
            </Field>
            <Field
              label={tr('记忆正文')}
              hint={tr('偏好正文按预算自动加载。决定和参考资料仅发送标题，可按需读取。请勿保存密钥。')}
            >
              <Input.TextArea
                rows={10}
                maxLength={8000}
                value={draft.body}
                onChange={(e) => edit({ ...draft, body: e.target.value, dirty: true })}
              />
            </Field>
          </div>
        ) : (
          <div className="centered">
            <Empty description={tr('选择或新建一条角色记忆')} />
          </div>
        )}
      </div>
    </>
  )
}

const origins = {
  get running() {
    return tr('执行中')
  },
  get queued() {
    return tr('排队中')
  },
  get paused() {
    return tr('已暂停')
  },
  get waiting() {
    return tr('等待答复')
  },
  get idle() {
    return tr('未在执行')
  },
}
const full = (at) => new Date(at).toLocaleString()
function Kept({ row, close }) {
  const { error } = useContext(Context)
  const [data, set] = useState(null)
  useEffect(() => {
    api('retained', { id: row.id, pid: row.pid }).then(set).catch(error)
  }, [row.id])
  return (
    <Modal open title={row.title} footer={null} onCancel={close} width={720}>
      <p className="muted">
        {tr('任务管理记录已永久删除，以下对话与已接受的材料仍保留。')} · {row.id}
      </p>
      {!data ? (
        <p>{tr('读取中…')}</p>
      ) : (
        <div style={{ maxHeight: 420, overflow: 'auto' }}>
          {(data.references || []).map((f, i) => (
            <details key={'f' + i}>
              <summary>{f.name}</summary>
              {f.body ? <pre>{f.body}</pre> : <span className="muted">{tr('图片材料')}</span>}
            </details>
          ))}
          {(data.chat || []).map((m, i) => (
            <p key={i}>
              <b>{m.by}</b>　{m.body}
            </p>
          ))}
          {!data.chat?.length && !data.references?.length && (
            <Empty description={tr('没有保留的对话或材料')} />
          )}
        </div>
      )}
    </Modal>
  )
}
export function Recycle() {
  const ctx = useContext(Context)
  const { state, project, run } = ctx
  const [viewing, view] = useState('')
  const [reading, read] = useState(null)
  const [sure, confirm] = useState('')
  const tasks = state.tasks
    .filter((t) => t.pid === project.id && t.deleted && !t.main)
    .sort((a, b) => b.deleted - a.deleted)
  const kept = (state.retained || []).filter((r) => r.pid === project.id)
  const open = tasks.find((t) => t.id === viewing)
  return (
    <details open>
      <summary>
        {tr('回收站 ·')} {tasks.length}
      </summary>
      <p className="muted">{tr('只显示当前项目。查看详情不会恢复任务或调用模型。')}</p>
      {tasks.length === 0 && <Empty description={tr('回收站为空')} />}
      {tasks.map((t) => (
        <article key={t.id} className="recycled">
          <b>{t.title}</b>
          <p>
            {tr('原状态')} · {origins[t.trashInfo?.status] || tr('未记录')} ·{' '}
            {stages[t.trashInfo?.stage || t.stage]}　{tr('删除于')}{' '}
            <span title={full(t.deleted)}>{when(t.deleted)}</span>
          </p>
          <Typography.Text code copyable={{ text: t.id, tooltips: [tr('复制任务 ID'), tr('已复制')] }}>
            {t.id}
          </Typography.Text>
          <Space style={{ marginTop: 8 }}>
            <Button onClick={() => view(t.id)}>{tr('查看详情')}</Button>
            <Button
              onClick={() =>
                run('restore', { id: t.id, pid: project.id, updated: t.updated }, tr('任务已恢复'))
              }
            >
              {tr('恢复任务')}
            </Button>
            <Popconfirm
              title={tr('永久删除任务记录、运行日志和专属截图？')}
              description={
                <div style={{ maxWidth: 340 }}>
                  <p>
                    {tr(
                      '将永久删除任务条目、执行、检查、监视快照和执行事件，无法恢复。对话、消息、已接受附件、其他任务的引用、工作区、分支和已合并代码仍保留。',
                    )}
                  </p>
                  <Checkbox checked={sure === t.id} onChange={(e) => confirm(e.target.checked ? t.id : '')}>
                    {tr('我已了解此操作不可撤销')}
                  </Checkbox>
                </div>
              }
              okButtonProps={{ danger: true, disabled: sure !== t.id }}
              onOpenChange={(v) => !v && confirm('')}
              onConfirm={() => run('purge', { id: t.id, pid: project.id, updated: t.updated, confirm: t.id })}
            >
              <Button danger>{tr('彻底删除')}</Button>
            </Popconfirm>
          </Space>
        </article>
      ))}
      {kept.length > 0 && (
        <>
          <h4>{tr('已彻底删除 · 保留的对话与材料')}</h4>
          {kept.map((r) => (
            <div className="row" key={r.id}>
              <span>{r.title}</span>
              <small className="muted">
                {when(r.purged)} · {r.messages} {tr('条消息')} · {r.files} {tr('份材料')}
              </small>
              <div className="spacer" />
              <Button size="small" onClick={() => read(r)}>
                {tr('查看')}
              </Button>
            </div>
          ))}
        </>
      )}
      {reading && <Kept row={reading} close={() => read(null)} />}
      {open && (
        <Context.Provider value={{ ...ctx, task: open }}>
          <Task readOnly close={() => view('')} />
        </Context.Provider>
      )}
    </details>
  )
}

// Project model usage: models by total tokens (model plus connection), share of the project
// total, per-task and Main detail, and cache hit rate. Unknown values show "—", never zero.
const rate = (read, all) => (all > 0 && read != null ? ((read * 100) / all).toFixed(1) + '%' : '—')
export function Usage() {
  const { project, state } = useContext(Context)
  const [range, choose] = useState(0)
  const [open, expand] = useState('')
  const since = range ? Date.now() - range * 86400000 : 0
  const rows = state.tasks
    .filter((t) => t.pid === project.id)
    .flatMap((t) => {
      const activity = t.modelActivity || []
      return [
        ...(t.usage || [])
          .filter((u) => !activity.length || u.at < activity[0].start)
          .map((u) => ({ ...u, task: t })),
        ...activity
          .filter((r) => r.tokens != null)
          .map((r) => ({
            model: r.model,
            connection: r.connection,
            at: r.end,
            tokens: r.tokens,
            split: r.usage,
            task: t,
          })),
      ]
    })
    .filter((row) => row.at >= since)
  const total = rows.reduce((n, r) => n + r.tokens, 0)
  const groups = new Map()
  for (const row of rows) {
    const key = (row.model || 'codex') + '\u0000' + (row.connection || '')
    if (!groups.has(key))
      groups.set(key, {
        key,
        model: row.model || tr('本机 Codex'),
        connection: row.connection,
        tokens: 0,
        rows: [],
      })
    const g = groups.get(key)
    g.tokens += row.tokens
    g.rows.push(row)
  }
  const cache = (list) => {
    let read = 0,
      all = 0,
      known = false
    for (const r of list) {
      const s = r.split
      if (!s || s.input == null || s.cacheRead == null) continue
      known = true
      read += s.cacheRead
      all += s.input + s.cacheRead + (s.cacheWrite || 0)
    }
    return known ? rate(read, all) : '—'
  }
  const sorted = [...groups.values()].sort((a, b) => b.tokens - a.tokens)
  return (
    <details open data-usage="">
      <summary>
        {tr('模型用量 ·')} {total.toLocaleString()} tokens
      </summary>
      <Segmented
        value={range}
        onChange={choose}
        options={[
          { label: tr('全部'), value: 0 },
          { label: tr('近 7 天'), value: 7 },
          { label: tr('近 30 天'), value: 30 },
        ]}
      />
      <p className="muted">
        {tr('缓存命中率')} · <span data-usage-cache="">{cache(rows)}</span>
      </p>
      {sorted.length === 0 && <Empty description={tr('暂无用量记录')} />}
      {sorted.map((g) => {
        const retired = g.connection && !state.profiles.some((p) => p.id === g.connection)
        const tasks = new Map(),
          main = { tokens: 0 }
        for (const r of g.rows) {
          if (r.task.main) main.tokens += r.tokens
          else
            tasks.set(r.task.id, {
              title: r.task.title,
              tokens: (tasks.get(r.task.id)?.tokens || 0) + r.tokens,
            })
        }
        const share = total > 0 ? (g.tokens * 100) / total : null
        return (
          <div key={g.key} className="usageRow" data-usage-row={g.model}>
            <button
              className="row"
              aria-expanded={open === g.key}
              onClick={() => expand(open === g.key ? '' : g.key)}
            >
              <b>{g.model}</b>
              {retired && <Tag>{tr('仅有历史记录')}</Tag>}
              <span className="spacer" />
              <span data-usage-tokens="">{g.tokens.toLocaleString()}</span>
              {share != null && <small data-usage-share="">{share.toFixed(1)}%</small>}
            </button>
            {share != null && (
              <div className="usageBar">
                <i style={{ width: share + '%' }} />
              </div>
            )}
            <small className="muted">
              {tr('缓存命中率')} {cache(g.rows)}
            </small>
            {open === g.key && (
              <div className="usageDetail" data-usage-detail="">
                {[...tasks.values()]
                  .sort((a, b) => b.tokens - a.tokens)
                  .map((t, i) => (
                    <p key={i} className="row">
                      {t.title}
                      <span className="spacer" />
                      {t.tokens.toLocaleString()}
                    </p>
                  ))}
                <p className="row">
                  {tr('Main 对话')}
                  <span className="spacer" />
                  {main.tokens.toLocaleString()}
                </p>
              </div>
            )}
          </div>
        )
      })}
      <p>{tr('按请求统计服务返回的用量，不含测试连接，不等同账单。未报告的用量不计入合计。')}</p>
    </details>
  )
}

export function Timeline({ history, items, select, more, detailId, clock }) {
  const [scale, zoom] = useState(1)
  const [raw, toggle] = useState(false)
  const commits = history.commits || []
  const track = useRef(null)
  const [filter, search] = useState('')
  const related = items.filter((t) =>
    [t.title, t.goal, t.id, t.sha, ...(t.tags || [])].join(' ').toLowerCase().includes(filter.toLowerCase()),
  )
  const owner = useContext(Context)
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    const change = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange',change)
    return () => document.removeEventListener('visibilitychange',change)
  }, [])
  const animate = visible && !owner.offline && !raw && !detailId && !history.failed
  const active = t => !t.paused && !t.trashing && t.path && t.busy && !['queued','chat','plan'].includes(t.busy)
  const previousLinks = useRef(null)
  React.useLayoutEffect(() => {
    if (!animate || !history.head) {previousLinks.current=null; return}
    const seen = previousLinks.current
    const links = new Map(seen)
    for (const el of track.current?.querySelectorAll('[data-work-card]') || []) {
      const id = el.dataset.workCard
      const version = el.dataset.relation
      links.set(id,version)
      if (seen?.has(id) && version && seen.get(id) !== version &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.querySelector('.rail')?.animate([{transform:'scaleX(0)'},{transform:'scaleX(1)'}],{duration:420})
      }
    }
    previousLinks.current = links
  })
  const positions = new Set(commits.map((c) => c.sha))
  const anchor = (t) => {
    const tip = history.refs?.[t.ref]
    if (tip && tip !== t.base && positions.has(tip)) return tip
    if (t.sha && positions.has(t.sha)) return t.sha
    if (active(t) && history.head && positions.has(history.head)) return history.head
    return positions.has(t.base) ? t.base : null
  }
  const annotation = (t) => {
    const tip = history.refs?.[t.ref]
    if (history.failed) return '历史不可用'
    if (t.ref && !tip) return '分支已删除'
    if (!tip || tip === t.base) return '暂无独立提交'
    if (history.mergedRefs?.includes(t.ref)) return '已汇入当前分支'
    if (!positions.has(tip)) return history.more ? '尚未加载该版本' : '历史不可用'
    return '未汇入'
  }
  const buttons = () => Array.from(track.current?.querySelectorAll('[data-work-card] button') || [])
  const focusCard = (id, moveFocus = false) => {
    const el = buttons().find((button) => button.parentElement.dataset.workCard === id)
    if (!el) return
    if (moveFocus) el.focus({ preventScroll: true })
    el.scrollIntoView({ block: 'center', inline: 'nearest' })
  }
  const latest = () => {
    const recent = [...related].sort((a, b) => b.updated - a.updated)
    const merged = recent.filter((t) => t.merged && positions.has(t.sha))
    const order = new Map(commits.map((c, i) => [c.sha, i]))
    merged.sort((a, b) => order.get(a.sha) - order.get(b.sha))
    return recent.find(active) || merged[0] || recent.find(anchor) || recent[0]
  }
  const locate = (moveFocus) => {
    const best = latest()
    if (best) focusCard(best.id, moveFocus)
    else track.current?.scrollTo(0, 0)
  }
  const returnTo = useRef(null)
  React.useLayoutEffect(() => {
    if (detailId || !returnTo.current) return
    const id = returnTo.current
    returnTo.current = null
    const button = buttons().find((b) => b.parentElement.dataset.workCard === id)
    ;(button || track.current)?.focus({ preventScroll: true })
  }, [detailId])
  const pending = useRef(null)
  const bounded = (v) => Math.min(2, Math.max(0.35, Math.round(v * 100) / 100))
  const resize = (value, pointer) => {
    const el = track.current
    const body = el?.querySelector('.history-surface')
    const next = bounded(value)
    if (!body || next === scale) return
    const rect = body.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const x = pointer?.clientX ?? box.left + el.clientWidth / 2
    const y = pointer?.clientY ?? box.top + el.clientHeight / 2
    pending.current = () => {
      const after = body.getBoundingClientRect()
      el.scrollBy(after.left + ((x - rect.left) * next) / scale - x,
                  after.top + ((y - rect.top) * next) / scale - y)
    }
    zoom(next)
  }
  const reset = (moveFocus) => {
    if (scale === 1) locate(moveFocus)
    else {
      pending.current = () => locate(moveFocus)
      zoom(1)
    }
  }
  React.useLayoutEffect(() => {
    const adjust = pending.current
    pending.current = null
    adjust?.()
  }, [scale])
  React.useLayoutEffect(() => {
    if (!raw && history) locate(false)
  }, [raw, !!history])
  React.useEffect(() => {
    const el = track.current
    if (!el) return
    const scroll = (e) => {
      if (!e.deltaY) return
      e.preventDefault()
      resize(scale * (e.deltaY > 0 ? 0.9 : 1.1), e)
    }
    el.addEventListener('wheel', scroll, { passive: false })
    return () => el.removeEventListener('wheel', scroll)
  }, [scale, raw, !!history])
  const keyNav = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
    const el = e.currentTarget
    if (e.target !== el && !e.target.closest('[data-work-card]')) return
    const list = buttons()
    const i = list.indexOf(e.target)
    const forward = ['ArrowDown', 'ArrowRight'].includes(e.key)
    if (forward || ['ArrowUp', 'ArrowLeft', 'End'].includes(e.key)) {
      const j = e.key === 'End' || (i < 0 && !forward) ? list.length - 1 : i + (forward ? 1 : -1)
      const target = list[Math.max(0, Math.min(list.length - 1, j))]
      if (!target) return
      focusCard(target.parentElement.dataset.workCard, true)
    } else if (e.key === 'Home') reset(true)
    else if (e.key === 'PageDown' || e.key === 'PageUp')
      el.scrollBy(0, (e.key === 'PageDown' ? 1 : -1) * el.clientHeight * 0.85)
    else if (['+', '=', '-', '0'].includes(e.key)) {
      const box = i >= 0 && e.target.getBoundingClientRect()
      resize(e.key === '0' ? 1 : scale + (e.key === '-' ? -0.15 : 0.15),
        box ? { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 } : null)
    } else return
    e.preventDefault()
  }
  const grouped = new Map()
  for (const t of related) {
    const key = anchor(t)
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(t)
  }
  const card = (t) => {
    const tip = history.refs?.[t.ref]
    const live = !!active(t)
    const actual = tip && tip !== t.base && tip === anchor(t)
    const hint = live && !actual && history.head && history.head === anchor(t)
    return (
      <div
        className="work-card"
        key={t.id}
        data-work-card={t.id}
        data-relation={actual ? tip + ':' + history.mergedRefs?.includes(t.ref) : ''}
        data-flow={live && animate && (actual || hint) ? 'on' : 'off'}
        data-link={actual ? 'git' : hint ? 'activity' : 'none'}
      >
        {(actual || hint) && <i aria-hidden="true" className="rail"
          style={{'--offset': -(related.indexOf(t)%11)*0.37+'s'}} />}
        {hint && <small>{tr('执行连线')}</small>}
        <button type="button" onClick={() => {
          returnTo.current = t.id
          select(t.id)
        }} title={t.title}>
          <b>{t.title}</b>
          <LiveLine task={t} worker animate={animate && live} />
          {elapsedOf(t, clock) != null && (
            <small className="track-time" title={tr('累计执行时长')}>{duration(elapsedOf(t, clock))}</small>
          )}
          <small>
            {owner.offline ? tr('连接中断') : t.paused ? tr('已暂停') : live ? tr('执行中') : stages[t.stage]}{' '}
            · {tr(annotation(t))}
          </small>
        </button>
      </div>
    )
  }
  const fit = () => {
    const el = track.current
    const body = el?.querySelector('.history-surface')
    if (body)
      zoom(
        bounded(
          Math.min(1, (el.clientWidth - 36) / body.offsetWidth, (el.clientHeight - 36) / body.offsetHeight),
        ),
      )
  }
  const pan = useRef(null)
  const lanes = []
  let count = 1
  const steps = commits.map((c, i) => {
    if (!lanes.includes(c.sha)) lanes.push(c.sha)
    const before = lanes.slice(),
      lane = before.indexOf(c.sha)
    lanes.splice(lane, 1)
    for (const [j, p] of c.parents.entries()) if (!lanes.includes(p)) lanes.splice(lane + j, 0, p)
    count = Math.max(count, before.length, lanes.length)
    const edges = before.flatMap((hash, k) =>
      (hash === c.sha ? c.parents : [hash]).map((target) => [k, lanes.indexOf(target)]),
    )
    return { c, edges, lane }
  })
  const x = (n) => 12 + 18 * n
  if (!history) return <p>{tr('正在读取版本历史…')}</p>
  return (
    <>
      <div className="row timeline-toolbar">
        <Button onClick={() => toggle(!raw)}>{raw ? tr('版本轨道') : tr('Git 原文')}</Button>
        {!raw && (
          <>
            <Button onClick={() => resize(scale - 0.15)}>−</Button>
            {Math.round(scale * 100)}%<Button onClick={() => resize(scale + 0.15)}>＋</Button>
            <Button onClick={fit}>{tr('适应画布')}</Button>
            <Button onClick={() => resize(1)}>100%</Button>
            <Button onClick={() => reset(false)}>{tr('回到最新')}</Button>
            <Input
              value={filter}
              onChange={(e) => search(e.target.value)}
              style={{ width: 160 }}
              placeholder={tr('查找任务')}
              allowClear
            />
            <small data-history-count="">
              {tr('已加载')} {commits.length} {tr('次提交 · 可拖动画布')}
            </small>
          </>
        )}
      </div>
      {raw ? (
        <pre className="patch">{history.raw}</pre>
      ) : (
        <div
          className="tracks"
          ref={track}
          tabIndex={0}
          role="region"
          aria-label={tr('方向键切换任务，回车查看，＋/− 缩放，Home 回到最新')}
          onKeyDown={keyNav}
          onPointerDown={(e) => {
            if (e.button !== 0 || e.target.closest('button,code,input')) return
            const el = e.currentTarget
            pan.current = [e.clientX + el.scrollLeft, e.clientY + el.scrollTop]
            el.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (pan.current && e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.scrollTo(pan.current[0] - e.clientX, pan.current[1] - e.clientY)
          }}
          onLostPointerCapture={() => {
            pan.current = null
          }}
        >
          {filter && (
            <Space wrap>
              {related.length
                ? related.slice(0, 12).map((t) => (
                    <Button key={t.id} size="small" onClick={() => focusCard(t.id)}>
                      {t.title}
                    </Button>
                  ))
                : tr('没有匹配任务')}
            </Space>
          )}
          {history.failed && <p role="alert">{tr('历史不可用')}</p>}
          {!history.failed && !commits.length && <p>{tr('暂无提交')}</p>}
          <div className="history-surface" style={{ zoom: scale, width: 'max-content' }}>
            {(grouped.get(null) || []).map(card)}
            {steps.map(({ c, edges, lane }, i) => (
              <div className="row commit" data-sha={c.sha} key={c.sha}>
                <svg width={x(count)} height={46} style={{ overflow: 'visible' }}>
                  {edges.map(([a, b], j) => (
                    <path
                      key={j}
                      d={'M' + x(a) + ' 23 C' + x(a) + ' 46 ' + x(b) + ' 46 ' + x(b) + ' 69'}
                      fill="none"
                      stroke={a ? '#999' : '#222'}
                      strokeWidth="1.7"
                    />
                  ))}
                  {(grouped.get(c.sha) || []).slice(0, 1).map((t) => {
                    const actual = history.refs?.[t.ref] === c.sha && c.sha !== t.base
                    const hint = active(t) && history.head === c.sha
                    const length=x(count)+10-x(lane)
                    const path='M' + x(lane) + ' 23 H' + (x(count) + 10)
                    return actual || hint ? (
                      <g key={t.id}>
                      <path
                        key={t.id}
                        d={path}
                        stroke={actual ? '#375849' : '#4281ae'}
                        strokeDasharray={actual ? undefined : '4 4'}
                        strokeWidth="2"
                      />
                      {animate && active(t) && <path className="path-light" d={path} strokeWidth="2.5"
                        strokeDasharray={'9 '+length} style={{'--travel':-(length+9),animationDuration:(length+9)/42+'s',animationDelay:-i*.37+'s'}} />}
                      </g>
                    ) : null
                  })}
                  <circle
                    cx={x(lane)}
                    cy={23}
                    r={5}
                    fill={i === 0 ? '#111' : 'white'}
                    stroke="#161616"
                    strokeWidth="2"
                  />
                </svg>
                {(grouped.get(c.sha) || []).map(card)}
                <code title={c.sha}>{c.sha.slice(0, 8)}</code>
                <b>{c.title}</b>
                <small>{c.refs}</small>
              </div>
            ))}
            {history.more && (
              <Button data-history-more="" type="link" onClick={more}>
                {tr('加载更早的提交')}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  )
}
