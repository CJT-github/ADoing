import { tr, language, trError } from './language'
import React, { createContext } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { Empty, Tag, Button, Select, Alert, Tooltip, Typography } from 'antd'
import { FilterOutlined, UpOutlined, DownOutlined } from '@ant-design/icons'
export const Context = createContext(null)
export const native = isTauri()
const secret = native || location.search ? '' : location.hash.slice(1) || history.state?.localSession
if (!native && location.hash && secret) history.replaceState({ localSession: secret }, '', '/')
export async function api(op, data = {}) {
  if (native)
    return invoke('request', { data: { ...data, op } }).catch((e) => {
      throw Error(trError(e?.message ?? e))
    })
  if (!secret) throw Error(tr('请从 ADoing 桌面端重新打开浏览器'))
  const reply = await fetch('/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
    body: JSON.stringify({ ...data, op }),
    redirect: 'error',
  })
  if (!reply.ok) throw Error(tr('本地连接已失效，请从桌面端重新打开'))
  const result = await reply.json()
  if (result.error) throw Error(trError(result.error))
  return result.value
}
export const stages = {
  get draft() {
    return tr('待开始')
  },
  get work() {
    return tr('进行中')
  },
  get review() {
    return tr('待审核')
  },
  get done() {
    return tr('已完成')
  },
}
export const deliveries = {
  get candidate() {
    return tr('候选待验证')
  },
  get awaiting() {
    return tr('待人工审核')
  },
  get merged() {
    return tr('已合并 · 待复测')
  },
  get recheckFailed() {
    return tr('合并后复测失败')
  },
  get verified() {
    return tr('已验证交付')
  },
  get unverified() {
    return tr('已合并 · 未复测')
  },
}
export const DeliveryTag = ({ t }) =>
  t.delivery ? (
    <Tag
      className={
        t.delivery === 'verified' ? 'verified' : t.delivery === 'recheckFailed' ? 'needs-action' : undefined
      }
    >
      {deliveries[t.delivery]}
    </Tag>
  ) : null
export const roles = {
  get plan() {
    return tr('Main 规划')
  },
  get lead() {
    return tr('TaskLead 负责人')
  },
  get build() {
    return tr('Worker 开发')
  },
  get review() {
    return tr('独立审查')
  },
}
export const when = (t) =>
  new Date(t).toLocaleString(language() === 'zh' ? 'zh-CN' : 'en-US', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
export const Field = ({ label, children, hint }) => (
  <div className="field">
    <div className="label">{label}</div>
    {children}
    {hint && <small>{hint}</small>}
  </div>
)
export const Log = ({ rows }) =>
  rows.length ? (
    rows.map((e, i) => (
      <article key={i}>
        <small>
          {when(e.at)}　{e.title} {e.outputKind && outputLabel(e)}
        </small>
        {excessive(e) || e.outputKind === 'explanation' ? (
          <details>
            <summary>{excessive(e) ? tr('模型输出异常长') + ' · ' + e.publicChars.toLocaleString() : <span className="log-explanation">{e.text}</span>}</summary>
            <pre>{e.text}</pre>
          </details>
        ) : <pre>{e.text}</pre>}
      </article>
    ))
  ) : (
    <Empty description={tr('暂无活动')} />
  )

// Unsent material stays only in this page: per conversation, tagged with the owning project.
// Files can be lost when the page leaves the project; selected references are kept.
const unsent = new Map()
const filled = (m) => Object.values(m || {}).some((v) => (Array.isArray(v) ? v.length : v))
export function keepFiles(key, pid, material) {
  if (pid && filled(material)) unsent.set(key, { pid, material })
  else unsent.delete(key)
}
export const heldFiles = (key) => unsent.get(key)?.material
export const filesIn = (pid) =>
  [...unsent.values()].filter((v) => v.pid === pid).reduce((n, v) => n + (v.material.references?.length || 0), 0)
export function dropFiles(pid) {
  for (const [key, v] of unsent) if (v.pid === pid) keepFiles(key, pid, { ...v.material, references: [] })
}
// Browser access only: opens another tab of this local session on the given project.
export function openTab(pid) {
  localStorage.project = pid
  window.open('/#' + secret, '_blank', 'noopener')
}
window.addEventListener('beforeunload', (e) => {
  if ([...unsent.values()].some((v) => v.material.references?.length)) e.preventDefault()
})

// Cumulative task execution time as recorded by the service, advancing locally while running.
export function elapsedOf(t, clock = Date.now()) {
  if (t.elapsed == null) return null
  return t.elapsed + (t.runningSince ? Math.max(0, clock - t.runningSince) : 0)
}
export function duration(ms) {
  const s = Math.floor(ms / 1000),
    h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60)
  const en = language() === 'en'
  if (h) return en ? `${h}h ${m}m` : `${h} 小时 ${m} 分`
  if (m) return en ? `${m}m ${s % 60}s` : `${m} 分 ${s % 60} 秒`
  return en ? `${s}s` : `${s} 秒`
}
export function useClock(active) {
  const [now, tick] = React.useState(Date.now())
  React.useEffect(() => {
    if (!active) return
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}
// When a task was formally delivered: its latest successful merge, if any.
export function deliveredAt(t) {
  let at = 0
  for (const d of t.deliveries || [])
    for (const c of d.checks || []) if (['merge', 'integrate'].includes(c.kind) && c.ok) at = Math.max(at, c.at)
  return at
}

// Team log over the most recent events the service sends (the window is taken before the
// member filter). Follows new matches only while scrolled to the bottom; reading keeps its
// record even after it leaves the window, until the reader jumps back to the latest.
function MemberList({ members, actor, filter, listRef }) {
  const group = (m) => m.actor === '负责人' ? 0 : m.status === 'running' ? 1 : 2
  const ordered = [...members.values()].sort((a,b) => group(a) - group(b))
  const status = { running: '执行中', completed: '已完成', paused: '已暂停', failed: '执行遇到问题' }
  return (
    <div className="member-strip">
      <div ref={listRef} className="member-list">
        {ordered.map((m) => {
          const selected = actor === m.actorId
          const label = tr(selected ? '取消筛选' : '筛选执行成员')
          return (
            <div key={m.actorId} className="member-entry" data-member={m.actorId}>
              <Tooltip trigger={['hover','focus']} title={
                <div style={{overflowWrap:'anywhere'}}>
                  <strong>{tr(m.actor || m.actorId)}</strong>
                  <div>{m.actorId}</div>
                  {[m.provider, m.model, m.effort].filter(Boolean).join(' · ')}
                </div>
              }>
                <span tabIndex={0}>
                  {tr(m.actor || m.actorId)}
                  {m.status && ' · ' + tr(status[m.status] || m.status)}
                  {m.model && ' · ' + m.model}
                </span>
              </Tooltip>
              <Tooltip title={label} trigger={['hover','focus']}>
                <Button size="small" type={selected ? 'primary' : 'text'} icon={<FilterOutlined />}
                  data-log-filter={m.actorId} aria-pressed={selected} aria-label={label + ' ' + m.actorId}
                  onClick={() => filter(selected ? '' : m.actorId)} />
              </Tooltip>
            </div>
          )
        })}
      </div>
      {ordered.length > 3 && <div className="member-pages">
        {[-1,1].map((d) => {
          const label = tr(d < 0 ? '上一组成员' : '下一组成员')
          return <Tooltip key={d} title={label} trigger={['hover','focus']}>
            <Button size="small" aria-label={label} icon={d < 0 ? <UpOutlined /> : <DownOutlined />}
              onClick={() => listRef.current.scrollBy(0,d * listRef.current.clientHeight)} />
          </Tooltip>
        })}
      </div>}
    </div>
  )
}

const outputLabel = (e) => tr(({ generating:'生成中', explanation:'说明', interrupted:'输出中断' })[e.outputKind] || '公开消息')
const excessive = (e) => e.publicChars > 20000 || e.upstreamCut

export function LiveLine({task, worker = false, animate = true}) {
  const event = task.events.findLast(e => e.outputKind && (!worker || e.actor?.startsWith('执行者 ')))
  const icon = React.useRef(null)
  const signature = event && [event.seq,event.publicChars].join('/')
  const previous = React.useRef()
  React.useLayoutEffect(()=>{
    if (animate && previous.current != null && signature && previous.current !== signature &&
        !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      icon.current?.animate([{transform:'translateY(0)'},{transform:'translateY(-3px)'},{transform:'translateY(0)'}],{duration:310})
    }
    previous.current = animate ? signature || '' : null
  },[signature,animate])
  if (!event) return null
  return <small className="live-output" data-kind={event.outputKind}>
    <b ref={icon}>{event.actor?.replace('执行者 ','W') || '·'}</b>
    <span>{outputLabel(event)} · {event.text.slice(0,160)}</span>
    {!worker && <time>{when(event.at)}</time>}
  </small>
}

export function TeamLog({ events, attempts, visible }) {
  const [actor, choose] = React.useState('')
  const [selectedRow, read] = React.useState(null)
  const [follow, setFollow] = React.useState(true)
  const box = React.useRef(null),
    mark = React.useRef(0),
    origin = React.useRef(null),
    listRef = React.useRef(null),
    memberTop = React.useRef(0)
  const rows = events.filter((e) => !actor || e.actorId === actor)
  const members = new Map()
  for (const m of attempts || []) if (m.actorId) members.set(m.actorId, m)
  for (const { actorId } of events) if (actorId && !members.has(actorId)) members.set(actorId, {actorId})
  if (actor && !members.has(actor)) members.set(actor, {actorId:actor})
  const actors = [...members.keys()]
  const key = (e) => e.seq ?? e.at + e.text
  const current = selectedRow && rows.find(e => key(e) === key(selectedRow))
  const inWindow = !!current
  const reading = current || selectedRow
  React.useEffect(() => {
    if (current && (current.text !== selectedRow.text || current.outputKind !== selectedRow.outputKind)) read(current)
  }, [current, selectedRow])
  const last = rows.at(-1)
  React.useLayoutEffect(() => {
    if (!visible || reading || !box.current) return
    const el = box.current
    if (origin.current != null) {
      const index = rows.findIndex((e) => key(e) === origin.current)
      const target = el.querySelectorAll('.logrow')[index]
      if (listRef.current) listRef.current.scrollTop = memberTop.current
      el.scrollTop = target ? target.getBoundingClientRect().top - el.getBoundingClientRect().top
        + el.scrollTop - mark.current : 0
      ;(target || el).focus({preventScroll:true})
      origin.current = null
    } else if (follow) el.scrollTop = el.scrollHeight
  }, [visible, rows.length, last && key(last), last?.text, reading, follow, actor])
  const filter = (id) => {
    choose(id)
    setFollow(true)
    const list = listRef.current
    const item = Array.from(list?.children || []).find((el) => el.dataset.member === id)
    if (item) {
      const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top
      if (top < 0 || top + item.offsetHeight > list.clientHeight)
        list.scrollTop += top - (list.clientHeight - item.offsetHeight) / 2
    }
  }
  const latest = () => {
    origin.current = null
    read(null)
    setFollow(true)
  }
  if (reading) {
    const list = inWindow ? rows : [reading]
    const attempt = attempts?.find((m) => m.id && m.id === reading.attemptId)
    const chars = reading.publicChars
    const at = list.findIndex((e) => key(e) === key(reading))
    return (
      <div className="teamlog reading" data-log-reading="">
        <div className="row">
          <Button
            size="small"
            data-log-back=""
            onClick={() => {
              setFollow(false)
              read(null)
            }}
          >
            {tr('返回')}
          </Button>
          <small className="muted">
            {actor || tr('全部执行成员')} · {at + 1}/{list.length}
          </small>
          <div className="spacer" />
          <Button size="small" disabled={at <= 0} onClick={() => read(list[at - 1])}>
            ‹
          </Button>
          <Button size="small" disabled={at >= list.length - 1} onClick={() => read(list[at + 1])}>
            ›
          </Button>
        </div>
        {!inWindow && (
          <Alert
            type="info"
            showIcon
            data-log-old=""
            title={tr('正在回看旧记录')}
            action={
              <Button size="small" onClick={latest}>
                {tr('跳到最新记录')}
              </Button>
            }
          />
        )}
        <small>
          {when(reading.at)} {reading.actorId ? '· ' + reading.actorId : ''}
        </small>
        {attempt?.model && <div>{[attempt.provider, attempt.model, attempt.effort].filter(Boolean).join(' · ')}</div>}
        {chars != null && <div>{outputLabel(reading)}{reading.upstreamCut && ' · ' + tr('上游长度截断')}{reading.truncated && ' · ' + tr('记录已截断')}</div>}
        {excessive(reading) ? (
          <details key={key(reading)}>
            <summary>{tr('模型输出异常长')} · {chars.toLocaleString()}</summary>
            <pre>{reading.text}</pre>
          </details>
        ) : <pre>{reading.text}</pre>}
      </div>
    )
  }
  return (
    <div className="teamlog">
      {actors.length > 0 && <MemberList members={members} actor={actor} filter={filter} listRef={listRef} />}
      <div className="row" style={{flexWrap:'wrap'}}>
        <Select
          size="small"
          style={{ width: 200, maxWidth: '100%' }}
          aria-label={tr('筛选执行成员')}
          value={actor}
          onChange={filter}
          options={[{ value: '', label: tr('全部执行成员') }, ...actors.map((value) => ({ value, label: value }))]}
        />
        {actor && <Typography.Text copyable={{text:actor,tooltips:[tr('复制执行 ID'),tr('已复制')]}} />}
        <small className="muted">
          {tr('最近')} {events.length} {tr('条')}
        </small>
        <div className="spacer" />
        {!follow && (
          <Button size="small" data-log-latest="" onClick={latest}>
            {tr('跳到最新记录')}
          </Button>
        )}
      </div>
      <div
        ref={box}
        className="loglist"
        data-log-list=""
        tabIndex={-1}
        onScroll={(e) => {
          const el = e.currentTarget
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 8)
        }}
      >
        {rows.length ? (
          rows.map((e) => (
            <button
              key={key(e)}
              className="logrow"
              data-seq={e.seq}
              onClick={(ev) => {
                origin.current = key(e)
                mark.current = ev.currentTarget.getBoundingClientRect().top - box.current.getBoundingClientRect().top
                memberTop.current = listRef.current?.scrollTop || 0
                read(e)
              }}
            >
              <small>
                {when(e.at)}
                {e.actorId ? ' · ' + e.actorId : ''}
              </small>
              {e.publicChars != null && <small data-kind={e.outputKind}>{excessive(e)
                ? tr('模型输出异常长') + ' · ' + e.publicChars.toLocaleString() : outputLabel(e)}</small>}
              <span className={e.outputKind==='explanation'?'log-explanation':''}>{e.text.split('\n',1)[0].slice(0,200)}</span>
            </button>
          ))
        ) : (
          <Empty description={tr('暂无活动')} />
        )}
      </div>
    </div>
  )
}

export const skillFields = { plan: 'mainSkills', lead: 'leadSkills', build: 'buildSkills' }

export function projectSkill(project, item, role) {
  const map = project?.[skillFields[role]]
  return map && Object.hasOwn(map, item.name)
    ? map[item.name] === item.id
    : !!(item.enabled && item.roles?.includes(role))
}
