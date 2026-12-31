import { Thinking } from './settings'
import { ChatInput } from './chat-input'
import { Activity, Deliveries } from './observability'
import { notice, deliveryCards } from './notifications'
import { tr } from './language'
import { Message } from './markdown'
import { TeamChoice, Attachments, Suggestion, MemoryUsage, Snapshots } from './interaction'
import { Response, Prototype } from './prototype'
import React, { useState, useContext, useRef, useEffect } from 'react'
import { Alert, Button, Checkbox, Input, Modal, Select, Space, Tag, Empty } from 'antd'
import {
  DeleteOutlined,
  CheckOutlined,
  CloseOutlined,
  CopyOutlined,
  PlusOutlined,
  BranchesOutlined,
  ArrowRightOutlined,
  InboxOutlined,
} from '@ant-design/icons'
import { Context, Field, when, stages, keepFiles, api, native, openTab } from './shared'

export function Control({ t, send }) {
  const [body, write] = useState('')
  const unsafe = ['deliver', 'ship'].includes(t.job?.op) && !t.question && t.next !== 'recheck'
  return (
    <>
      {t.publishing && !t.busy && (
        <Alert
          type="warning"
          title={tr('本次合并需要核对')}
          description={tr('若目标分支已指向候选提交，可恢复交付记录。此操作不会修改仓库。')}
          action={<Button onClick={() => send('recover')}>{tr('核对交付')}</Button>}
        />
      )}
      {t.paused && (
        <Alert
          type="warning"
          title={t.question ? tr('TaskLead 等待决定') : tr('执行已暂停')}
          description={
            <>
              {t.question ? (
                <>
                  <p>{t.question}</p>
                  <Input.TextArea
                    rows={3}
                    value={body}
                    onChange={(e) => write(e.target.value)}
                    placeholder={tr('补充决策，交回原任务')}
                  />
                </>
              ) : (
                <p>
                  {unsafe
                    ? tr('请结束本轮并重新授权交付。')
                    : tr('继续将重新运行中断阶段') + ' ' + t.next + tr('，请先检查已写入的内容。')}
                </p>
              )}
              <Space style={{ marginTop: 10 }}>
                {!unsafe && (
                  <Button
                    type="primary"
                    disabled={!!t.question && !body.trim()}
                    onClick={async () => {
                      if (await send(t.question ? 'answer' : 'resume', { body })) write('')
                    }}
                  >
                    {t.question ? tr('答复并继续') : tr('继续执行')}
                  </Button>
                )}
                <Button onClick={() => send('discard')}>{tr('结束本轮')}</Button>
              </Space>
            </>
          }
        />
      )}
    </>
  )
}

export function ChangeGoal({ t, send }) {
  const { state } = useContext(Context)
  const [draft, edit] = useState(null)
  const [saving, save] = useState(false)
  const [preview, show] = useState(null)
  const [attempt, retry] = useState(0)
  const origin = state.tasks.find((row) => row.main && row.id === t.origin && row.pid === t.pid)
  const choices = (origin?.chat || []).flatMap((m) => m.designs || [])
  const selected = choices.find((d) => d.version === draft?.version)
  const stale = draft && draft.updated !== t.updated
  const ready = selected && preview?.version === selected.version && !!preview.source
  const query = selected && {
    id: origin.id,
    pid: t.pid,
    message: selected.message,
    version: selected.version,
  }
  useEffect(() => {
    let active = true
    show(null)
    if (query)
      api('prototype', query).then(
        (source) => {
          if (active) show({ version: query.version, source })
        },
        (e) => {
          if (active) show({ version: query.version, error: e.message })
        },
      )
    return () => {
      active = false
    }
  }, [selected?.version, attempt, t.id])
  return (
    <>
      <Button
        disabled={!!t.busy || t.paused}
        onClick={() => edit({ goal: t.goal, plan: t.plan, updated: t.updated })}
      >
        {tr('调整目标')}
      </Button>
      <Modal
        title={tr('调整目标与方案')}
        open={!!draft}
        onCancel={() => !saving && edit(null)}
        width={780}
        confirmLoading={saving}
        okButtonProps={{ disabled: !!stale || (!!draft?.version && (!ready || !draft.confirmed)) }}
        okText={tr('确认变更')}
        onOk={async () => {
          if (saving || stale || (draft.version && (!ready || !draft.confirmed))) return
          save(true)
          try {
            const { goal, plan, updated } = draft
            if (
              await send('changeGoal', {
                pid: t.pid,
                goal,
                plan,
                updated,
                design: query,
                confirmDesign: query?.version,
              })
            )
              edit(null)
          } finally {
            save(false)
          }
        }}
      >
        <p>{tr('保留工作区和原始记录。候选版本、测试和审核结论将失效。如有 OpenSpec 文件，请重新同步。')}</p>
        {stale && <Alert type="warning" title={tr('任务版本已更新，请重试')} />}
        {(choices.length > 0 || draft?.version) && (
          <Field label={tr('目标原型')}>
            <Select
              data-goal-design=""
              style={{ width: '100%' }}
              allowClear
              disabled={saving}
              placeholder={tr('保留现有原型')}
              value={draft?.version}
              options={choices.map((d, i) => ({
                value: d.version,
                label:
                  (d.name || tr('方案') + ' ' + (i + 1)) +
                  ' · v' +
                  d.revision +
                  ' · ' +
                  when(d.at) +
                  ' · ' +
                  d.version,
              }))}
              onChange={(version) => edit({ ...draft, version, confirmed: false })}
            />
            {draft?.version &&
              (!selected ? (
                <Alert type="warning" title={tr('原型已更新，请重新选择并确认')} />
              ) : preview?.error ? (
                <Alert
                  type="error"
                  title={preview.error}
                  action={<Button onClick={() => retry((n) => n + 1)}>{tr('刷新')}</Button>}
                />
              ) : ready ? (
                <div data-goal-preview="">
                  <Prototype
                    key={selected.version}
                    html={preview.source}
                    refresh={() => retry((n) => n + 1)}
                  />
                  <Checkbox
                    checked={!!draft.confirmed}
                    disabled={saving}
                    onChange={(e) => edit({ ...draft, confirmed: e.target.checked })}
                  >
                    {tr('确认将此版本用于当前任务，原版本保留在历史目标中')}
                  </Checkbox>
                </div>
              ) : (
                <p role="status">{tr('正在加载原型')}</p>
              ))}
          </Field>
        )}
        <Field label={tr('验收目标')}>
          <Input.TextArea
            rows={4}
            value={draft?.goal}
            onChange={(e) => edit({ ...draft, goal: e.target.value })}
          />
        </Field>
        <Field label={tr('实施方案')}>
          <Input.TextArea
            rows={9}
            value={draft?.plan}
            onChange={(e) => edit({ ...draft, plan: e.target.value })}
          />
        </Field>
      </Modal>
    </>
  )
}

export function Conversations({ current, pick, start, select }) {
  const { state, project, run, error } = useContext(Context)
  const [archive, show] = useState(false)
  const [menu, display] = useState(false)
  const [q, search] = useState('')
  const sessions = state.tasks
    .filter((t) => t.pid === project.id && t.main && !!t.archived === archive)
    .sort((a, b) => b.updated - a.updated)
  const active = sessions.find((t) => t.id === current) || sessions[0]
  const results = sessions.filter((t) =>
    [t.title, t.goal, ...t.chat.map((m) => m.body)].join(' ').toLowerCase().includes(q.toLowerCase()),
  )
  const [confirming, confirm] = useState(null)
  const [saving, save] = useState(false)
  const [copied, setCopied] = useState('')
  const list = useRef(null)
  const selected = useRef(active?.id)
  selected.current = active?.id
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(''), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  function findRow(id) {
    return Array.from(list.current?.querySelectorAll('[data-session]') || []).find(
      (row) => row.dataset.session === id,
    )
  }
  function cancel(id) {
    confirm(null)
    requestAnimationFrame(() => findRow(id)?.querySelector('[data-delete-session]')?.focus())
  }
  async function remove() {
    if (saving || !confirming) return
    const { id, updated } = confirming
    const row = findRow(id)
    const order = results.map((t) => t.id)
    const index = order.indexOf(id)
    const neighbors = [...order.slice(index + 1), ...order.slice(0, index).reverse()]
    const currentIndex = sessions.findIndex((t) => t.id === id)
    const next = sessions[currentIndex + 1] || sessions[currentIndex - 1]
    let restore = row?.contains(document.activeElement)
    const moved = (e) => {
      if (!row?.contains(e.target)) restore = false
    }
    document.addEventListener('focusin', moved)
    save(true)
    try {
      if (!(await run('deleteConversation', { id, pid: project.id, updated, confirm: id }))) return
      keepFiles(id, project.id, null)
      try {
        sessionStorage.removeItem('main-draft-' + id)
      } catch (e) {
        error(e)
      }
      if (list.current && selected.current === id) pick(next?.id || '')
      requestAnimationFrame(() => {
        if (!restore || !list.current || document.activeElement !== document.body) return
        const target = neighbors.map(findRow).find(Boolean)?.querySelector('.session-open')
        ;(target || list.current).focus()
      })
    } finally {
      document.removeEventListener('focusin', moved)
      save(false)
      confirm(null)
    }
  }
  return (
    <div className={'dialogues chatlayout ' + (menu || !active ? 'listing' : '')}>
      <Button className="compact-only" size="small" onClick={() => display(!menu)}>
        {menu ? tr('返回讨论') : tr('全部会话')}
      </Button>
      <div className="sessions">
        <div className="row">
          <Button
            type="primary"
            block
            icon={<PlusOutlined />}
            onClick={() => {
              show(false)
              display(false)
              start()
            }}
          >
            {tr('新建会话')}
          </Button>
          <Button
            title={archive ? tr('返回会话') : tr('已归档会话')}
            type={archive ? 'primary' : 'default'}
            icon={<InboxOutlined />}
            onClick={() => {
              confirm(null)
              show(!archive)
            }}
          />
        </div>
        <Input
          allowClear
          placeholder={archive ? tr('查找已归档会话') : tr('搜索会话')}
          value={q}
          onChange={(e) => {
            confirm(null)
            search(e.target.value)
          }}
        />
        <div ref={list} className="session-results" tabIndex={-1} role="group" aria-label={tr('全部会话')}>
          {results.map((t) => (
            <div
              className={'session-item ' + (active?.id === t.id ? 'current' : '')}
              key={t.id}
              data-session={t.id}
            >
              <button
                className="session-open"
                title={t.title}
                onClick={() => {
                  confirm(null)
                  pick(t.id)
                  display(false)
                }}
              >
                <b>{t.title}</b>
                <small>
                  {t.busy ? tr('运行中') : when(t.updated)} · {t.chat.length} {tr('条消息')}
                </small>
              </button>
              {confirming?.id === t.id ? (
                <div
                  className="session-confirm"
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && !saving) {
                      e.preventDefault()
                      cancel(t.id)
                    }
                  }}
                >
                  <span>{tr('永久删除此会话？')}</span>
                  <Button
                    size="small"
                    danger
                    autoFocus
                    data-delete-yes=""
                    aria-label={tr('确认删除')}
                    loading={saving}
                    icon={<CheckOutlined />}
                    onClick={remove}
                  />
                  <Button
                    size="small"
                    data-delete-no=""
                    aria-label={tr('取消')}
                    disabled={saving}
                    icon={<CloseOutlined />}
                    onClick={() => cancel(t.id)}
                  />
                </div>
              ) : (
                <>
                  <Button
                    size="small"
                    type="text"
                    data-copy-session=""
                    title={tr('复制会话 ID')}
                    aria-label={tr('复制会话 ID')}
                    icon={copied === t.id ? <CheckOutlined /> : <CopyOutlined />}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(t.id)
                        setCopied(t.id)
                      } catch {
                        error(Error(tr('复制失败，请检查剪贴板权限')))
                      }
                    }}
                  />
                  <Button
                    size="small"
                    type="text"
                    danger
                    disabled={!!t.busy || !!t.paused || saving}
                    data-delete-session=""
                    title={tr('永久删除')}
                    aria-label={tr('永久删除')}
                    icon={<DeleteOutlined />}
                    onClick={() => confirm({ id: t.id, updated: t.updated })}
                  />
                </>
              )}
            </div>
          ))}
          {!results.length && q && (
            <Button block onClick={() => search('')}>
              {tr('清空搜索')}
            </Button>
          )}
          <span className="session-status" role="status">
            {copied ? tr('已复制') : ''}
          </span>
        </div>
      </div>
      {active ? (
        <Dialogue t={active} key={active.id} select={select} />
      ) : (
        <div className="centered">
          <Empty description={archive ? tr('没有归档会话') : tr('从项目需求开始，与 Main 讨论可行方案')}>
            {!archive && <Button onClick={start}>{tr('开始讨论')}</Button>}
          </Empty>
        </div>
      )}
    </div>
  )
}

function Dialogue({ t, select }) {
  const { state, run, spotlight, point, locate } = useContext(Context)
  const [manager, manage] = useState(null)
  const card = useRef(null)
  const mark = spotlight?.id === t.id ? spotlight.message : null
  const [draft, edit] = useState(null)
  const [name, rename] = useState(null)
  const [prototype, adopt] = useState('')
  const frozen = t.proposals?.find((s) => s.id === t.proposal)
  const canShip = draft?.auto && !draft.spec && draft.command.trim() && /^\s*- \[ \] .+/m.test(draft.plan)
  const [pending, set] = useState(false)
  const end = useRef(null)
  const children = state.tasks.filter((r) => r.origin === t.id && !r.deleted)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [t.chat.length, t.plan, t.pending?.length])
  useEffect(() => {
    if (!mark || !card.current) return
    const el = card.current
    const focus = setTimeout(() => {
      el.scrollIntoView({ block: 'center' })
      el.focus({ preventScroll: true })
    }, 350)
    const clear = setTimeout(() => point(null), 5500)
    return () => {
      clearTimeout(focus)
      clearTimeout(clear)
    }
  }, [spotlight, t.id])
  const busy = pending || !!t.busy || t.paused
  const call = async (op, data = {}) => {
    set(true)
    try {
      return await run(op, { id: t.id, updated: t.updated, ...data })
    } finally {
      set(false)
    }
  }
  const launch = async () => {
    const child = await call('launch', { ...draft, prototype, proposal: t.proposal })
    if (child) {
      edit(null)
      adopt('')
      if (draft.auto && !child.problem)
        await run(draft.ship && canShip ? 'ship' : 'pipeline', {
          authorize: !!(draft.ship && canShip),
          nonWeb: !!(draft.ship && canShip),
          id: child.id,
          updated: child.updated,
          team: draft.team,
          command: draft.command,
        })
      select(child.id)
    }
  }
  return (
    <div className="thread">
      <div className="row">
        <b className="truncate">{t.title}</b>
        <Tag>Main</Tag>
        <Snapshots t={t} />
        <MemoryUsage t={t} />
        <div className="spacer" />
        <Button size="small" disabled={busy} onClick={() => rename(t.title)}>
          {tr('重命名')}
        </Button>
        <Button size="small" disabled={busy} onClick={() => call('archive')}>
          {t.archived ? tr('还原') : tr('归档')}
        </Button>
      </div>
      <div className="transcript">
        <small>
          {tr('初始需求 ·')}　{t.branch}
        </small>
        <p>{t.goal}</p>
        <Attachments t={t} files={t.references} />
        {[...t.chat, ...deliveryCards(state.tasks, t)].map((m, i) =>
          m.target ? (
            <section data-delivery-card={m.id} key={m.id}>
              <small>Main · {when(m.at)}</small>{' '}
              <Tag>{tr(m.purpose === 'completion' ? '已完成' : '需关注')}</Tag>
              <Button
                type="link"
                onClick={() => {
                  select(m.target)
                  locate({ task: m.target, submission: m.submission, nonce: Date.now() })
                }}
              >
                {tr(m.label)} · {m.body} · {m.sha?.slice(0, 10)}
              </Button>
            </section>
          ) : m.task ? (
            <Button
              key={i}
              disabled={!children.some((c) => c.id === m.task)}
              icon={<BranchesOutlined />}
              onClick={() => select(m.task)}
            >
              {m.body}
            </Button>
          ) : (
            <section
              tabIndex={-1}
              data-main-card={m.id}
              ref={mark && m.id === mark ? card : null}
              className={mark && m.id === mark ? 'main-spotlight' : m.by === '我' ? 'mine' : ''}
              key={m.id || i}
            >
              <small>{m.by === '我' ? tr('我') : m.by}</small>
              {(m.purpose === 'attention' || m.scope) && <Tag>{tr('需关注')}</Tag>}
              <Attachments t={t} m={m} files={m.material} />
              {m.scope ? (
                <details open={m.id === t.scope}>
                  <summary>
                    {m.id === t.scope
                      ? tr('待确认范围')
                      : t.proposals?.some((p) => p.scope === m.id)
                        ? tr('已确认范围')
                        : tr('历史范围')}
                  </summary>
                  <Message body={m.body} />
                </details>
              ) : m.by === 'Main' ? (
                <Response body={m.body} choose={adopt} t={t} m={m} />
              ) : (
                <Message body={m.body} />
              )}
              {m.manage && !t.archived && (
                <Button onClick={() => manage(m.manage)}>{tr('核对项目操作')}</Button>
              )}
              <Suggestion m={m} call={call} busy={busy || t.archived} />
            </section>
          ),
        )}
        {children.map((c) => (
          <div className="handoff" key={c.id}>
            <Button type="text" onClick={() => select(c.id)}>
              {c.title} · {c.busy ? tr('运行中') : stages[c.stage]} <ArrowRightOutlined />
            </Button>
            {notice(c) && (
              <Tag>
                {notice(c).type === 'completion' ? '✓ ' : '! '}
                {tr(notice(c).title)} {c.sha?.slice(0, 10)}
              </Tag>
            )}
            <Deliveries t={c} />
            {c.question && (
              <Control t={c} send={(op, data) => run(op, { id: c.id, updated: c.updated, ...data })} />
            )}
            {c.problem && <p>{c.problem.slice(-400)}</p>}
          </div>
        ))}
        {t.plan && (
          <details open className="proposal">
            <summary>{tr('实施提案')}</summary>
            <p>{t.plan}</p>
            {frozen && (
              <Space>
                <Tag>
                  {tr('待确认 ·')} {frozen.id}
                </Tag>
                <Button
                  size="small"
                  disabled={busy || t.archived}
                  onClick={() => call('rejectPlan', { proposal: frozen.id })}
                >
                  {tr('拒绝提案')}
                </Button>
              </Space>
            )}
          </details>
        )}
        {t.partial && (
          <section>
            <small>{tr('Main · 正在生成')}</small>
            <Message body={t.partial} />
          </section>
        )}
        {t.pending?.map((m) => (
          <section className="mine" key={m.id}>
            <Tag>{tr('待发送')}</Tag>
            <Attachments t={t} m={m} files={m.material} />
            {m.body}
          </section>
        ))}
        {t.busy && (
          <small>
            {tr('正在处理 ·')} {t.events.at(-1)?.text.slice(0, 120)}
          </small>
        )}
        {t.problem && <Alert type="error" title={t.problem.slice(-500)} />}
        <Activity key={t.id} t={t} />
        <Control t={t} send={call} />
        <div ref={end} />
      </div>
      {!t.archived && (
        <ChatInput
          manager={manager}
          manage={manage}
          t={t}
          pending={pending}
          send={call}
          header={
            <>
              <Thinking role="main" />
              {prototype && (
                <Tag closable onClose={() => adopt('')}>
                  {tr('已选入一份原型，确认提案后交给任务')}
                </Tag>
              )}
            </>
          }
        >
          <Button
            disabled={busy}
            onClick={() => call('plan', { explore: true, plan: t.plan, command: t.command })}
          >
            {tr('探索范围')}
          </Button>
          <Button
            disabled={busy}
            onClick={() => call('plan', { plan: t.plan, command: t.command, scope: t.scope, prototype })}
          >
            {t.scope ? tr('按此范围拟提案') : t.plan ? tr('重新规划') : tr('生成提案')}
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              if (frozen) adopt(frozen.prototype)
              edit({
                title: frozen?.title ?? t.title,
                goal: frozen?.goal ?? t.goal,
                plan: frozen?.plan ?? t.plan,
                command: frozen?.command ?? t.command ?? '',
                team: true,
                preset: t.preset || '',
                auto: false,
              })
            }}
          >
            {tr('核对并建任务')}
          </Button>
          <div className="spacer" />
          {t.busy && (
            <>
              <Button onClick={() => call('pause')}>{tr('暂停')}</Button>
              <Button onClick={() => call('stop')}>{tr('停止')}</Button>
            </>
          )}
        </ChatInput>
      )}
      <Modal
        title={tr('重命名会话')}
        open={name !== null}
        onCancel={() => rename(null)}
        onOk={async () => {
          if (await call('rename', { title: name })) rename(null)
        }}
      >
        <Input maxLength={120} value={name} onChange={(e) => rename(e.target.value)} />
      </Modal>
      <Modal
        title={tr('确认 Main 提案')}
        width={650}
        open={!!draft}
        onCancel={() => edit(null)}
        confirmLoading={pending}
        okText={
          draft?.ship && canShip
            ? tr('授权并启动自动交付')
            : draft?.auto
              ? tr('确认并开始执行')
              : tr('创建独立工作区')
        }
        onOk={launch}
      >
        {draft && (
          <>
            {prototype && (
              <details>
                <summary>{tr('已选原型')}</summary>
                <Prototype html={prototype} />
              </details>
            )}
            {['title', 'goal', 'plan', 'command'].map((k, i) => (
              <Field
                key={k}
                label={
                  [
                    tr('任务名称'),
                    tr('目标与验收条件'),
                    tr('实施方案（用 - [ ] 添加验收项）'),
                    tr('测试命令'),
                  ][i]
                }
              >
                <Input.TextArea
                  autoSize={{ minRows: [1, 2, 5, 1][i], maxRows: 10 }}
                  value={draft[k]}
                  onChange={(e) => edit({ ...draft, ship: false, [k]: e.target.value })}
                />
              </Field>
            ))}
            <Field label={tr('变更标识（选填，用于生成任务 ID）')}>
              <Input
                placeholder={tr('如 add-export')}
                value={draft.change}
                onChange={(e) => edit({ ...draft, change: e.target.value })}
              />
            </Field>
            <Field label={tr('角色分配')}>
              <Select
                value={draft.preset}
                options={[
                  { label: tr('全局分配'), value: '' },
                  ...state.presets.map((p) => ({ label: p.name, value: p.id })),
                ]}
                onChange={(preset) =>
                  edit({ ...draft, preset, assignments: undefined, skillIds: undefined, undo: null })
                }
              />
            </Field>
            <TeamChoice draft={draft} edit={edit} />
            <Space wrap>
              <Checkbox checked={draft.team} onChange={(e) => edit({ ...draft, team: e.target.checked })}>
                {tr('多 Worker 分工')}
              </Checkbox>
              <Checkbox
                checked={draft.auto}
                onChange={(e) => edit({ ...draft, ship: false, auto: e.target.checked })}
              >
                {tr('立即开发、提交、测试并审查')}
              </Checkbox>
              <Checkbox
                checked={!!draft.spec}
                onChange={(e) => edit({ ...draft, spec: e.target.checked, ship: false })}
              >
                {tr('建任务时写入 OpenSpec（需验收清单）')}
              </Checkbox>
              <Checkbox
                disabled={!canShip}
                checked={!!(draft.ship && canShip)}
                onChange={(e) => edit({ ...draft, ship: e.target.checked })}
              >
                {tr('确认是非网页任务，授权复测后自动合并到')} {t.branch}
              </Checkbox>
            </Space>
            <p>
              {tr(
                '执行会将需求和上下文发送给模型，并在本机运行测试命令。自动交付需立即执行、测试命令和清单，并保持初始工作区干净。',
              )}
            </p>
            <Space wrap>
              <Button
                disabled={pending}
                onClick={async () => {
                  if (await call('publishPlan', { ...draft, prototype })) edit(null)
                }}
              >
                {frozen ? tr('修改后重新发布') : tr('保存提案快照')}
              </Button>
              <Button
                disabled={pending}
                onClick={async () => {
                  if (await call('refresh', draft)) edit(null)
                }}
              >
                {tr('保存方案并刷新基准')}
              </Button>
            </Space>
          </>
        )}
      </Modal>
    </div>
  )
}

export function Overview({ choose, connect, current }) {
  const { state, run, modal, offline } = useContext(Context)
  const [q, search] = useState('')
  const query = q.trim().toLowerCase()
  const groups = new Map()
  for (const t of state.tasks ?? []) {
    if (t.deleted) continue
    if (!groups.has(t.pid)) groups.set(t.pid, [])
    groups.get(t.pid).push(t)
  }
  const entries = state.projects.map((p) => {
    const records = groups.get(p.id) ?? []
    const tasks = records.filter((t) => !t.main && !t.archived)
    const active =
      !offline && Array.isArray(state.tasks)
        ? tasks.filter((t) => t.busy && t.busy !== 'queued').length
        : null
    return { p, records, tasks, active }
  })
  const visible = entries.filter(({ p }) => [p.name, p.root].some((v) => v?.toLowerCase().includes(query)))
  const running = entries.filter(({ p }) => !p.stopped && !p.stopping).length
  const count = !offline && Array.isArray(state.tasks) ? entries.reduce((n, row) => n + row.active, 0) : '—'
  return (
    <>
      <div className="row overview-head">
        <h2>{tr('项目总览')}</h2>
        <div className="spacer" />
        <Input.Search
          allowClear
          style={{ width: 230 }}
          value={q}
          placeholder={tr('查找项目名称或路径')}
          onChange={(e) => search(e.target.value)}
        />
        <Button type="primary" onClick={connect}>
          {tr('连接仓库')}
        </Button>
      </div>
      <div data-project-totals="">
        {tr('全部项目')} {entries.length}　·　{tr('运行中')} {running}　·　{tr('执行中的任务')} {count}
      </div>
      {!entries.length ? (
        <Empty description={tr('还没有连接项目。点击「连接仓库」选择本地 Git 仓库根目录。')} />
      ) : !visible.length ? (
        <Empty description={tr('没有匹配的项目')} />
      ) : (
        <table className="pgrid">
          <thead>
            <tr>
              <th>{tr('项目与仓库路径')}</th>
              <th>{tr('项目状态')}</th>
              <th>{tr('执行中的任务')}</th>
              <th>{tr('项目操作')}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(({ p, records, tasks, active }) => (
              <tr className="projectcard" aria-current={current === p.id || undefined} key={p.id}>
                <td>
                  <button className="project-name" onClick={() => choose(p.id)}>
                    <BranchesOutlined /> <b>{p.name}</b> {current === p.id && <Tag>{tr('当前项目')}</Tag>}{' '}
                    <ArrowRightOutlined />
                  </button>
                  <div className="project-path">{p.root}</div>
                  <small>
                    {tasks.length} {tr('项任务')} · {tasks.filter((t) => t.paused || t.problem).length}{' '}
                    {tr('需处理')} · {records.filter((t) => t.main).length} {tr('个会话')} ·{' '}
                    {records.reduce((n, t) => n + (t.tokens || 0), 0).toLocaleString()} tokens
                  </small>
                </td>
                <td>
                  <Tag data-runtime="" color={p.stopped ? 'default' : 'green'}>
                    {p.stopping ? tr('停止中…') : p.stopped ? tr('已停止') : tr('运行中')}
                  </Tag>
                </td>
                <td>
                  <span className="project-mobile-label">{tr('执行中的任务')} </span>
                  <b data-running="">{active ?? '—'}</b>
                </td>
                <td>
                  <div className="projectactions">
                    {!native && (
                      <Button size="small" onClick={() => openTab(p.id)}>
                        {tr('在新标签页打开')}
                      </Button>
                    )}
                    <Button
                      size="small"
                      data-project-switch={p.id}
                      disabled={p.stopping}
                      onClick={async () => {
                        if (
                          p.stopped ||
                          (await modal.confirm({
                            title: tr('停止此项目？'),
                            content: tr('暂停该项目的排队和运行任务，并关闭托管预览。其他项目继续运行。'),
                          }))
                        )
                          await run('switchProject', { pid: p.id, stopped: !p.stopped, wait: 0 })
                      }}
                    >
                      {p.stopping
                        ? tr('停止中…')
                        : p.stopped
                          ? tr('启动项目')
                          : records.some((t) => t.busy)
                            ? tr('停止运行')
                            : tr('停止项目')}
                    </Button>
                    {p.stopped && !p.stopping && (
                      <Button
                        size="small"
                        data-remove-project={p.id}
                        onClick={async () => {
                          if (
                            await modal.confirm({
                              title: tr('从列表移除此项目？'),
                              content: tr(
                                '只从项目列表移除，保留仓库、工作区、任务和项目设置。重新添加同一仓库会恢复原项目。',
                              ),
                            })
                          )
                            await run('removeProject', { pid: p.id }, tr('已从列表移除'))
                        }}
                      >
                        {tr('从列表移除')}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
