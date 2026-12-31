import React, { useContext, useState, useRef, useEffect } from 'react'
import { Button, Modal, Tag, Space, Select, Image } from 'antd'
import { FileTextOutlined } from '@ant-design/icons'
import { Context, api, when } from './shared'
import { tr } from './language'
import { download } from './records.mjs'

const kinds = {
  completed: '已完成',
  running: '进行中',
  failed: '失败',
  invalid_arguments: '工具参数无效',
  tool: '工具调用',
  cancelled: '已取消',
  repeated: '重复输出',
  empty: '空响应',
  truncated: '输出截断',
  incomplete: '中断',
  request: '发送',
  response: '响应',
  backoff: '等待重试',
  retry: '重试',
  submit: '提交候选',
  check: '命令测试',
  review: '审查',
  isolate: '隔离测试',
  integrate: '自动合并',
  merge: '合并',
  browser: '浏览器验收',
  recheck: '合并后复测',
  recheckBlocked: '复测前同步受阻',
  revise: '退回修改',
  sync: '同步目标分支',
  repair: '请求修复',
}
function label(key) {
  return tr(kinds[key] || key)
}
function elapsed(ms) {
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s'
}

function ContextUsage({ row }) {
  const usage = row.usage
  const c = row.context
  if (!c?.window) return null
  const reported = usage?.input != null
  const count = reported ? usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) : c.estimate
  const pct = (count * 100) / c.window
  return (
    <div className="context-usage" data-context-usage="">
      <small>
        {tr('上下文占用')} · {tr(reported ? '接口输入' : '文本估算')} {count.toLocaleString()} /{' '}
        {c.window.toLocaleString()} tokens · {pct.toFixed(1)}%
      </small>
      <div>
        <i
          style={{
            width: Math.min(100, pct) + '%',
            background: c.threshold && pct >= c.threshold ? '#ac5b0a' : '#3974b7',
          }}
        />
        {c.threshold && (
          <b style={{ left: c.threshold + '%' }} title={tr('自动压缩') + ' ' + c.threshold + '%'} />
        )}
      </div>
    </div>
  )
}
export function Activity({ t }) {
  const [open, set] = useState(false),
    [actor, choose] = useState('')
  const rows = t.modelActivity || [],
    digest = t.historyDigest
  if (!rows.length && !digest?.body) return null
  const actors = [...new Set(rows.map((r) => r.actor))]
  return (
    <>
      <Button size="small" type="link" onClick={() => set(true)}>
        {tr('模型请求')} · {rows.length}
        {digest?.body ? ' / ' + tr('历史摘要') : ''}
      </Button>
      <Modal title={tr('模型请求')} width={740} open={open} onCancel={() => set(false)} footer={null}>
        {digest?.body && (
          <details>
            <summary>
              {tr('历史摘要')} · {digest.covered} {tr('条消息')}
            </summary>
            <pre className="recordText">{digest.body}</pre>
          </details>
        )}
        <Select
          style={{ width: '100%', marginBlock: 12 }}
          value={actor}
          onChange={choose}
          options={[
            { value: '', label: tr('全部角色') },
            ...actors.map((value) => ({ value, label: tr(value) })),
          ]}
        />
        <div className="auditList">
          {[...rows]
            .reverse()
            .filter((r) => !actor || r.actor === actor)
            .map((r) => (
              <article key={r.id}>
                <Space wrap>
                  <strong>{tr(r.actor)}</strong>
                  <span>
                    {r.provider || 'Codex'} · {r.model}
                  </span>
                  <Tag>
                    {r.status === 'completed' ? '✓ ' : ''}
                    {label(r.status)}
                  </Tag>
                  {when(r.start)}
                  <span>
                    {elapsed(r.elapsedMs || 0)} · {r.tokens ?? '—'} tokens
                  </span>
                </Space>
                <ContextUsage row={r} />
                {r.effort && (
                  <Tag>
                    {tr('请求思考强度')} · {r.effort}
                  </Tag>
                )}
                <div className="muted">
                  {r.phases
                    .map(
                      (p) =>
                        label(p.kind) +
                        (p.http ? ' ' + p.http : '') +
                        (p.end ? ' (' + elapsed(p.end - p.start) + ')' : ''),
                    )
                    .join(' → ')}
                </div>
                <small>
                  {r.id}
                  {r.retryOf ? ' ← ' + r.retryOf : ''}
                </small>
              </article>
            ))}
        </div>
      </Modal>
    </>
  )
}
function Proof({ id, check }) {
  const { error } = useContext(Context),
    [src, show] = useState('')
  return src ? (
    <Image width="100%" src={src} />
  ) : (
    <Button size="small" onClick={() => api('shot', { id, check }).then(show).catch(error)}>
      {tr('查看截图')}
    </Button>
  )
}
export function Deliveries({ t, focus }) {
  const [open, set] = useState(false),
    [key, choose] = useState('')
  // A message for an older submission opens that version, never the current candidate.
  useEffect(() => {
    if (focus?.submission && t.deliveries?.some((r) => r.id === focus.submission)) {
      choose(focus.submission)
      set(true)
    }
  }, [focus?.nonce])
  const rows = t.deliveries || [],
    selected = rows.find((r) => r.id === key) || rows.at(-1)
  if (!selected) return null
  return (
    <>
      <Button type="link" size="small" onClick={() => set(true)}>
        {tr('验收历史')} · {rows.length}
      </Button>
      <Modal title={tr('验收历史')} width={760} open={open} onCancel={() => set(false)} footer={null}>
        <Select
          style={{ width: '100%' }}
          value={selected.id}
          onChange={choose}
          options={rows
            .map((v, i) => ({
              value: v.id,
              label: '#' + (i + 1) + ' · ' + v.sha.slice(0, 12) + ' · ' + when(v.at),
            }))
            .reverse()}
        />
        <p>{selected.goal}</p>
        <div className="auditList">
          <code>
            {selected.branch} · {selected.sha}
          </code>
          {selected.command && <pre className="recordText">{selected.command}</pre>}
          {selected.steps?.map((step, i) => (
            <div key={i}>
              {step.done ? '✓ ' : '○ '}
              {step.label} {step.proof}
            </div>
          ))}
          {[...selected.checks].reverse().map((c) => (
            <article key={c.id}>
              <Space wrap>
                <Tag>
                  {c.ok ? '✓ ' : '× '}
                  {label(c.kind)} · {c.ok ? tr('成功') : tr('失败')}
                </Tag>
                {when(c.at)}
              </Space>
              {c.merged && (
                <div className="muted" data-merge-link="">
                  {tr('获准候选')} <code>{c.candidate?.slice(0, 12)}</code> → {tr('合入提交')}{' '}
                  <code>{c.merged.slice(0, 12)}</code>
                  {c.title ? ' · ' + c.title : ''}
                </div>
              )}
              {c.text && <pre className="recordText">{c.text}</pre>}
              {c.proof?.steps?.length > 0 && (
                <pre className="recordText">{JSON.stringify(c.proof.steps, null, 2)}</pre>
              )}
              {c.proof?.screenshot && <Proof id={t.id} check={c.id} />}
            </article>
          ))}
        </div>
      </Modal>
    </>
  )
}
export function ServiceLogs({ inline = false }) {
  const { error } = useContext(Context),
    [open, set] = useState(inline),
    [body, update] = useState(''),
    [busy, wait] = useState(false),
    log = useRef()
  async function read(full = false) {
    wait(true)
    try {
      const time = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
      const text = await api('serviceLog', { full })
      if (full) download(new Blob([text], { type: 'text/plain' }), 'ADoing-' + time + '.log')
      else update(text)
    } catch (e) {
      error(e)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    if (open && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [body, open])
  useEffect(() => {
    if (inline) read()
  }, [inline])
  const content = (
    <>
      <p>{tr('显示最近 128 KiB，仅记录操作、耗时和状态。')}</p>
      <pre ref={log} className="recordText serviceLog">
        {body}
      </pre>
      <Space>
        <Button loading={busy} onClick={() => read()}>
          {tr('刷新')}
        </Button>
        <Button disabled={busy} onClick={() => read(true)}>
          {tr('下载保留的日志')}
        </Button>
      </Space>
    </>
  )
  if (inline) return content
  return (
    <>
      <button
        className="nav"
        onClick={() => {
          set(true)
          read()
        }}
      >
        <FileTextOutlined />
        {tr('服务日志')}
      </button>
      <Modal title={tr('服务日志')} width={800} open={open} onCancel={() => set(false)} footer={null}>
        {content}
      </Modal>
    </>
  )
}
export function TaskTags({ t, send, disabled }) {
  const [open, set] = useState(false),
    [tags, edit] = useState([]),
    [suggest, show] = useState(false)
  const { state } = useContext(Context)
  const options = [
    ...new Set(
      state.tasks.filter((row) => row.pid === t.pid && !row.deleted).flatMap((row) => row.tags || []),
    ),
  ].map((value) => ({ value, label: value }))
  return (
    <>
      <Button
        type="link"
        size="small"
        disabled={!!disabled}
        onClick={() => {
          show(false)
          edit(t.tags || [])
          set(true)
        }}
      >
        {tr('任务标签')} {t.tags?.map((tag) => '#' + tag).join(' ')}
      </Button>
      <Modal
        title={tr('任务标签')}
        open={open}
        onCancel={() => set(false)}
        onOk={async () => {
          if (await send('tags', { tags })) set(false)
        }}
        okButtonProps={{ disabled: !!disabled }}
      >
        <Select
          mode="tags"
          placement="topLeft"
          listHeight={116}
          open={suggest}
          onOpenChange={show}
          onSelect={() => show(false)}
          placeholder={tr('输入标签并按回车')}
          style={{ width: '100%' }}
          value={tags}
          maxCount={12}
          options={options}
          onChange={edit}
        />
      </Modal>
    </>
  )
}
import guide from '../README.md?raw'
import pkg from '../package.json'
import { native } from './shared'
import { UpdateControls } from './updates'
export function About({ logo, inline = false }) {
  const [open, set] = useState(false)
  const { updates } = useContext(Context)
  const content = (
    <>
      <Space>
        <img width="48" src={logo} alt="" />
        <div>
          <strong>
            ADoing · {tr('工作台版本')} {pkg.version}
          </strong>
          <div>{tr(native ? '桌面应用' : '独立浏览器服务或桌面共享入口')}</div>
        </div>
      </Space>
      <p>{tr('连接本地 Git 仓库，设定模型与角色，使用智能对话规划并交接任务。')}</p>
      {native && <UpdateControls {...updates} />}
      <details>
        <summary>{tr('使用指南')} · 简体中文</summary>
        <pre className="recordText serviceLog">{guide}</pre>
      </details>
    </>
  )
  if (inline) return content
  return (
    <>
      <button
        className="version"
        style={{ cursor: 'pointer', background: 'transparent', border: 0, width: '100%' }}
        title={tr('关于 ADoing')}
        onClick={() => set(true)}
      >
        <i />
        {tr(updates.release ? '发现新版本' : '本地工作台')}
        <span>v{updates.release?.version || pkg.version}</span>
      </button>
      <Modal title={tr('关于 ADoing')} open={open} footer={null} onCancel={() => set(false)} width={710}>
        {content}
      </Modal>
    </>
  )
}
