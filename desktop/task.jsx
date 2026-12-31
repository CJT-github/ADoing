import { Activity, Deliveries, TaskTags } from './observability'
import { tr } from './language'
import { Message } from './markdown'
import { ChatInput } from './chat-input'
import { Attachments, MemoryUsage, Snapshots, Workers } from './interaction'
import { Prototype } from './prototype'
import React, { useContext, useState, useEffect, useRef } from 'react'
import {
  App,
  Drawer,
  Button,
  Tag,
  Space,
  Checkbox,
  Input,
  InputNumber,
  Select,
  Alert,
  Tooltip,
  Segmented,
  Divider,
  Image,
  Popconfirm,
  Typography,
} from 'antd'
import {
  FolderOpenOutlined,
  CopyOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  DeleteOutlined,
  DownloadOutlined,
  MessageOutlined,
  EllipsisOutlined,
} from '@ant-design/icons'
import { Context, Field, stages, roles, Log, TeamLog, api, DeliveryTag, elapsedOf, duration, useClock } from './shared'
import { Control, ChangeGoal } from './conversations'
import { Changes } from './changes'
function Proof({ t, send, working }) {
  const { project, run, error } = useContext(Context)
  const [cmd, command] = useState(
      t.previewCmd || project.previewCmd || 'npm run dev -- --host 127.0.0.1 --port {port}',
    ),
    [port, change] = useState(t.port || 0),
    [rows, set] = useState(t.browserSteps || [{ action: 'text', value: '' }]),
    [shot, show] = useState('')
  useEffect(() => {
    if (t.evidence?.screenshot) api('shot', { id: t.id }).then(show).catch(error)
  }, [t.evidence?.screenshot])
  const update = (i, k, v) => set(rows.map((r, j) => (i === j ? { ...r, [k]: v } : r)))
  return (
    <>
      <Field
        label={tr('启动命令')}
        hint={tr('在当前任务工作区执行。请确保项目依赖已安装，并将服务绑定至 127.0.0.1。')}
      >
        <Input value={cmd} onChange={(e) => command(e.target.value)} />
      </Field>
      <Field
        label={tr('本机端口')}
        hint={tr('0 表示自动分配。通过 PORT 环境变量或 {port} 将端口传给应用。')}
      >
        <InputNumber min={0} max={65535} value={port} onChange={(v) => change(v || 0)} />
      </Field>
      {t.preview ? (
        <Space>
          <Button type="link" onClick={() => run('openPreview', { id: t.id })}>
            {t.preview.url}
          </Button>
          <Button disabled={working} onClick={() => send('stopPreview')}>
            {tr('停止预览')}
          </Button>
        </Space>
      ) : (
        <Popconfirm
          title={tr('确认在本机执行预览命令？')}
          description={cmd}
          onConfirm={() => send('preview', { cmd, port })}
        >
          <Button type="primary" disabled={working}>
            {tr('启动预览')}
          </Button>
        </Popconfirm>
      )}
      <Divider /> <h3>{tr('浏览器验收')}</h3>
      <p>{tr('提交审查后可执行。首次执行后，合并将要求同一版本和同一预览实例的有效结果。')}</p>
      {rows.map((r, i) => (
        <div className="row step" key={i}>
          <span>{i + 1}</span>
          <Select
            style={{ width: 130, flexShrink: 0 }}
            value={r.action}
            onChange={(v) => update(i, 'action', v)}
            options={[
              ['text', tr('包含文字')],
              ['visible', tr('元素可见')],
              ['click', tr('点击元素')],
              ['fill', tr('填写输入框')],
            ].map(([value, label]) => ({ value, label }))}
          />
          {r.action !== 'text' && (
            <Input
              placeholder={tr('CSS 选择器')}
              value={r.selector}
              onChange={(e) => update(i, 'selector', e.target.value)}
            />
          )}
          {['text', 'fill'].includes(r.action) && (
            <Input
              placeholder={tr('文字内容')}
              value={r.value}
              onChange={(e) => update(i, 'value', e.target.value)}
            />
          )}
          <Button icon={<DeleteOutlined />} onClick={() => set(rows.filter((_, n) => n !== i))} />
        </div>
      ))}
      <Space>
        <Button onClick={() => set([...rows, { action: 'text' }])} icon={<PlusOutlined />}>
          {tr('添加步骤')}
        </Button>
        <Button
          disabled={
            working ||
            !t.preview ||
            t.stage !== 'review' ||
            !rows.length ||
            rows.some((x) => (x.action === 'text' ? !x.value : !x.selector))
          }
          type="primary"
          onClick={() => send('browser', { steps: rows })}
        >
          {tr('运行验收')}
        </Button>
      </Space>
      {t.browserRequired && (
        <p>
          {t.browserPass && t.browserPass === t.sha && t.preview?.nonce === t.browserNonce
            ? tr('✓ 当前版本已通过')
            : tr('需重新验收')}
        </p>
      )}
      {shot && (
        <>
          <h3>{tr('上次通过的截图')}</h3>
          <Image src={shot} />
        </>
      )}
    </>
  )
}
export function Task({ close, readOnly = false, focus }) {
  const { state, project, task: t, run, message, error, modal, reload } = useContext(Context)
  const [tab, change] = useState('任务'),
    [plan, edit] = useState(t.plan),
    [command, cmd] = useState(t.command || project.command || ''),
    [team, toggle] = useState(!!t.team),
    [note, write] = useState(''),
    [pending, set] = useState(false)
  const preset = state.presets?.find((item) => item.id === t.preset)
  const assignments = t.assignment?.roles || preset?.roles || state.roles
  const modelFor = (role) =>
    state.profiles.find((item) => item.id === (assignments[role] || (role === 'lead' && assignments.build)))
  const working = readOnly || !!t.busy || pending || !!t.paused || !!t.trashing,
    stage = t.stage
  // Review evidence beside the original TaskLead conversation; narrow screens switch panes.
  const [paired, pair] = useState(false),
    [width, measure] = useState(innerWidth)
  const clock = useClock(!!t.runningSince)
  const [extraWork, setExtraWork] = useState('')
  const [visitedLogs, setVisitedLogs] = useState(false)
  useEffect(() => {
    if (tab === '运行记录') setVisitedLogs(true)
  }, [tab])
  const wide = width >= 1200,
    narrow = width < 640
  // On narrow screens the secondary actions fold into a row that opens on demand.
  const [more, fold] = useState(false)
  const shell = useRef(null),
    mark = useRef(0),
    pairButton = useRef(null)
  useEffect(() => {
    const resize = () => measure(innerWidth)
    addEventListener('resize', resize)
    return () => removeEventListener('resize', resize)
  }, [])
  const body = () => shell.current?.closest('.ant-drawer-body')
  function togglePair(next) {
    if (!wide && next) mark.current = body()?.scrollTop || 0
    pair(next)
    if (!wide && !next)
      requestAnimationFrame(() => {
        if (body()) body().scrollTop = mark.current
        pairButton.current?.focus()
      })
  }
  useEffect(() => {
    if (!paired) return
    const esc = (e) => {
      if (e.key === 'Escape' && !e.target.closest?.('.chat-entry:has(.chat-choices)')) {
        e.stopPropagation()
        togglePair(false)
      }
    }
    addEventListener('keydown', esc, true)
    return () => removeEventListener('keydown', esc, true)
  }, [paired, wide])
  useEffect(() => {
    edit(t.plan)
  }, [t.plan])
  async function send(op, data = {}, ok) {
    if (readOnly || t.trashing) {
      message.info(tr('回收站中的任务只读，请先恢复'))
      return false
    }
    set(true)
    try {
      const result = await run(op, { id: t.id, updated: t.updated, ...data }, ok)
      if (result && ['revise', 'repair', 'build', 'pipeline'].includes(op)) write('')
      if (result && op === 'archive') close()
      return !!result
    } finally {
      set(false)
    }
  }
  const moved = () => {
    message.success(tr('已移入回收站，可在设置中恢复'))
    close()
  }
  const unconfirmed = () =>
    message.warning(tr('正在停止任务，尚未确认移入回收站。任务仍保留，可稍后在看板或回收站按 ID 核对。'), 8)
  // The request is sent once. Network loss does not cancel it, so the outcome is read back by ID.
  async function remove() {
    set(true)
    // Stable for this click only: a replay of it can never remove the task after a restore.
    const request = globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(16).slice(2)
    try {
      const result = await api('trash', { id: t.id, pid: project.id, request, life: t.life ?? 0 })
      await reload().catch(() => {})
      result?.deleted ? moved() : unconfirmed()
    } catch (e) {
      try {
        const status = await api('trashStatus', { id: t.id, pid: project.id })
        await reload().catch(() => {})
        if (status.deleted) moved()
        else if (status.trashing) unconfirmed()
        else error(e)
      } catch {
        message.warning(tr('无法确认删除结果。请勿重复操作，恢复连接后按任务 ID 在看板或回收站核对。'), 8)
      }
    } finally {
      set(false)
    }
  }
  const dialogue = (
    <>
      {!t.chat.length && <p>{tr('与规划角色讨论项目目标，后续执行会参考最近 12 条消息。')}</p>}
      {t.chat.map((m, i) => (
        <article key={i}>
          <strong>{m.by === '我' ? tr('我') : m.by}</strong>
          <Message body={m.body} />
          <Attachments t={t} m={m} files={m.material}/>
        </article>
      ))}
      {t.pending?.map(m=><article key={m.id}><small>{tr('排队发送')}</small><Message body={m.body}/><Attachments t={t} m={m} files={m.material}/></article>)}
      {!readOnly && !t.archived && <ChatInput key={t.id} t={t} pending={pending} send={send}/>}
    </>
  )
  const confirm = (title, content, op, data) =>
    modal.confirm({ title, content, okText: tr('确认'), onOk: () => send(op, data) })
  const replay = t.browserRequired
    ? ' ' +
      tr('将停止候选预览，在目标仓库启动以下命令并重新执行浏览器验收。') +
      ' ' +
      (t.verifiedPreview?.cmd || t.previewCmd)
    : ''
  const test = (
    <Field
      label={tr('测试命令（可选）')}
      hint={tr('填写后必须在候选提交上通过，才能合并。只运行可信的代码。')}
    >
      <Input
        value={command}
        onChange={(e) => cmd(e.target.value)}
        disabled={working}
        placeholder={tr('例如 npm test')}
      />
    </Field>
  )
  const exportFile = async () => {
    try {
      await api('export', { id: t.id })
      message.success(tr('已导出至工作台数据目录的 exports 文件夹'))
    } catch (e) {
      error(e)
    }
  }
  const actions = (
    <>
      {['work', 'review'].includes(stage) && <ChangeGoal t={t} send={send} />}
      <Popconfirm
        title={tr('将任务移入回收站？')}
        description={
          t.busy
            ? tr('先停止调度、负责人、执行者、命令和预览，确认停止后才移入回收站。保留分支和工作区。')
            : tr('停止预览，保留分支和工作区。可在项目设置中恢复。')
        }
        onConfirm={remove}
      >
        <Button
          disabled={pending || !!t.trashing}
          loading={pending || !!t.trashing}
          title={tr('移到回收站')}
          aria-label={tr('移到回收站')}
          icon={<DeleteOutlined />}
        />
      </Popconfirm>
      <Button onClick={exportFile} icon={<DownloadOutlined />}>
        {tr('导出')}
      </Button>
      <Button disabled={working} onClick={() => send('archive')}>
        {t.archived ? tr('还原') : tr('归档')}
      </Button>
    </>
  )
  return (
    <Drawer
      open
      rootClassName={narrow ? 'narrowDrawer' : undefined}
      title={
        <div className="row">
          <Tag>{stages[stage]}</Tag>
          <DeliveryTag t={t} />
          <span className="title">{t.title}</span>
        </div>
      }
      size={narrow ? width : paired && wide ? Math.min(1120, width * 0.92) : Math.min(830, width * 0.84)}
      keyboard={!paired}
      onClose={close}
      extra={
        readOnly ? (
          <Tag>{tr('回收站 · 只读')}</Tag>
        ) : (
          <Space size={narrow ? 4 : 8}>
            {stage === 'review' && (
              <Button
                ref={pairButton}
                aria-pressed={paired}
                title={tr('原 TaskLead 对话')}
                aria-label={tr('原 TaskLead 对话')}
                icon={<MessageOutlined />}
                onClick={() => togglePair(!paired)}
              />
            )}
            {narrow ? (
              <Button
                aria-expanded={more}
                aria-label={tr('更多操作')}
                title={tr('更多操作')}
                data-more-actions=""
                icon={<EllipsisOutlined />}
                onClick={() => fold(!more)}
              />
            ) : (
              actions
            )}
          </Space>
        )
      }
    >
      <div ref={shell} className={paired ? 'pairLayout' + (wide ? ' wide' : '') : undefined}>
      <div className={paired ? (wide ? 'pairMain' : 'pairMain hiddenPane') : undefined}>
      {narrow && more && !readOnly && (
        <div className="drawerActions" role="toolbar" aria-label={tr('更多操作')}>
          {actions}
        </div>
      )}
      {readOnly && (
        <Alert
          showIcon
          type="warning"
          title={tr('回收站中的任务')}
          description={tr('只读查看，不会恢复任务或调用模型。恢复后才能继续操作。')}
        />
      )}
      {t.trashing && (
        <Alert
          showIcon
          type="info"
          title={tr('正在停止并移入回收站')}
          description={tr('已记录删除请求，确认全部执行停止后才会移出看板。')}
        />
      )}
      <div className="row">
        <Typography.Text code copyable={{ text: t.id, tooltips: [tr('复制任务 ID'), tr('已复制')] }}>
          {t.id}
        </Typography.Text>
        <code>{t.branch}</code>
        <div className="spacer" />
        <span className="muted" data-detail-elapsed="">
          {tr('累计执行时长')} ·{' '}
          {elapsedOf(t, clock) != null
            ? duration(elapsedOf(t, clock))
            : t.stage === 'draft'
              ? tr('尚未开始')
              : tr('未记录')}
        </span>
        <span className="muted">{t.tokens.toLocaleString()} tokens</span>
      </div>
      <Snapshots t={t} />
        <MemoryUsage t={t} />
      <Space wrap>
        <Activity t={t} />
        <Deliveries t={t} focus={focus} />
        <TaskTags t={t} disabled={working || t.paused || t.archived} send={send} />
      </Space>
      <Workers t={t} />
      <div className="tab">
        <Segmented
          options={['任务', '讨论', ...(t.path ? ['差异', '预览与验收'] : []), '运行记录'].map((value) => ({
            value,
            label: tr(value),
          }))}
          value={tab}
          onChange={change}
        />
      </div>
      {t.busy && !readOnly && (
        <Alert
          showIcon
          type="info"
          title={(roles[t.busy] || tr('任务')) + tr('执行中')}
          description={t.events.at(-1)?.text.slice(0, 250)}
          action={
            !t.trashing && <Space>
              <Button onClick={() => send('pause')}>{tr('暂停')}</Button>
              <Button onClick={() => send('stop')}>{tr('停止')}</Button>
            </Space>
          }
        />
      )}
      {!readOnly && t.busy === 'build' && t.team && !t.trashing && !t.workers?.closed && t.workers?.jobs?.length < 8 && (
        <Space.Compact block>
          <Input value={extraWork} maxLength={2000} onChange={e=>setExtraWork(e.target.value)}
            placeholder={tr('向负责人说明需要补充的分工')} />
          <Button disabled={t.workers.pending || !extraWork.trim()} onClick={async () => {
            if (await run('expandTeam',{id:t.id,pid:t.pid,run:t.job.run,body:extraWork})) setExtraWork('')
          }}>{tr(t.workers.pending ? '等待增派' : '增派 Worker')}</Button>
        </Space.Compact>
      )}
      {t.partial && <Message body={t.partial} />}
      {!readOnly && <Control t={t} send={send} />}
      {t.problem && (
        <Alert
          type="error"
          title={tr('本轮执行未完成')}
          description={<pre>{t.problem.slice(-2000)}</pre>}
        />
      )}
      {tab === '任务' && (
        <>
          <details>
            <summary>
              {tr('执行方案')}　{t.assignment?.custom ? tr('已调整 ·') + ' ' : ''}
              {t.assignment?.name || preset?.name || tr('全局角色分配')}
            </summary>
            {Object.entries(roles).map(([role, title]) => {
              const profile = modelFor(role)
              if (role === 'lead' && (!modelFor('build') || modelFor('build').kind === 'codex')) return null
              return (
                <div key={role} className="row step">
                  <b>{title}</b>
                  <span>
                    {t.assignment && (
                      <small>
                        {t.assignment.skills
                          .filter((s) => s.roles.includes(role))
                          .map((s) => s.name)
                          .join('、')}{' '}
                      </small>
                    )}
                    {profile?.name || tr('本机 Codex CLI')}　{profile?.model || tr('默认模型')}
                  </span>
                </div>
              )
            })}
          </details>
          <h3>{tr('需求说明')}</h3>
          <pre>{t.goal}</pre>
          {t.prototype && (
            <details>
              <summary>{tr('已采用的原型')}</summary>
              <Prototype html={t.prototype} />
            </details>
          )}
          {!!t.revisions?.length && (
            <details>
              <summary>
                {tr('历史目标 ·')} {t.revisions.length}
              </summary>
              {t.revisions.map((v) => (
                <article key={v.at}>
                  <b>{v.goal}</b>
                  <pre>{v.plan}</pre>
                  {v.prototype && <details data-old-prototype="">
                    <summary>{tr('历史原型')}</summary>
                    <Prototype html={v.prototype}/>
                  </details>}
                </article>
              ))}
            </details>
          )}
          {t.isolatedPass && t.isolatedPass === t.sha && <Tag>{tr('隔离复测已通过')}</Tag>}
          {t.references?.map((r, i) => (
            <Tag key={i}>{r.name}</Tag>
          ))}
          {stage === 'draft' ? (
            <>
              <Field
                label={tr('实施方案')}
                hint={tr('用 - [ ] 开头的行会成为验收项。AI 生成时会将任务和所需上下文发送给所选模型。')}
              >
                <Input.TextArea
                  value={plan}
                  rows={11}
                  disabled={working}
                  onChange={(e) => edit(e.target.value)}
                  placeholder={tr('写明步骤、涉及范围和验收条件，或让 AI 生成方案。')}
                />
              </Field>
              {test}
              <Space wrap>
                <Button disabled={working} onClick={() => send('plan', { plan, command })}>
                  {tr('AI 生成方案')}
                </Button>
                <Button disabled={working} onClick={() => send('save', { plan, command }, tr('已保存'))}>
                  {tr('保存草稿')}
                </Button>
                <Button
                  disabled={working}
                  onClick={() => send('refresh', { plan, command }, tr('基准已更新，请重新检查方案'))}
                >
                  {tr('刷新基准')}
                </Button>
                <Button
                  type="primary"
                  disabled={working || !plan.trim()}
                  onClick={() => send('approve', { plan, command })}
                >
                  {tr('确认并创建工作区')}
                </Button>
              </Space>
            </>
          ) : (
            <>
              <div className="path">
                <Typography.Text copyable>{t.path}</Typography.Text>
                <Button icon={<FolderOpenOutlined />} onClick={() => run('openFolder', { id: t.id })}>
                  {tr('打开目录')}
                </Button>
              </div>
              <details>
                <summary>{tr('实施方案')}</summary>
                <pre>{t.plan}</pre>
              </details>
              {t.steps?.length > 0 && (
                <>
                  <h3>
                    {tr('验收清单')}　{t.steps.filter((x) => x.done).length} / {t.steps.length}
                  </h3>
                  {t.steps.map((s, i) => (
                    <div className="check" key={i}>
                      <Checkbox
                        checked={s.done}
                        disabled={working || stage === 'done'}
                        onChange={() => send('step', { index: i })}
                      >
                        {s.label}
                        {s.proof && <small> · {s.proof}</small>}
                      </Checkbox>
                    </div>
                  ))}
                </>
              )}
              {stage === 'work' && (
                <>
                  <Space>
                    <Button
                      disabled={working}
                      onClick={() =>
                        confirm(
                          tr('写入 OpenSpec 文件？'),
                          tr('会覆盖该任务目录下的提案、设计、规格和清单。'),
                          'writeSpec',
                        )
                      }
                    >
                      {tr('写入 OpenSpec')}
                    </Button>
                    <Button disabled={working} onClick={() => send('readSpec')}>
                      {tr('读回任务清单')}
                    </Button>
                  </Space>
                  {t.spec && <p>{t.spec}</p>}
                  <Field label={tr('补充指令')}>
                    <Input.TextArea
                      rows={3}
                      disabled={working}
                      value={note}
                      onChange={(e) => write(e.target.value)}
                    />
                  </Field>
                  {test}
                  <Checkbox checked={team} disabled={working} onChange={(e) => toggle(e.target.checked)}>
                    {tr('允许负责人分工并行执行（会增加模型调用）')}
                  </Checkbox>
                  <div className="actions">
                    <Button disabled={working} onClick={() => send('build', { body: note, team, command })}>
                      {tr('仅 AI 开发')}
                    </Button>
                    <Button
                      disabled={working}
                      onClick={() =>
                        confirm(
                          tr('提交当前改动？'),
                          tr('将任务工作区所有未忽略的文件提交到本地任务分支，请先核对差异。'),
                          'submit',
                          { command },
                        )
                      }
                    >
                      {tr('提交审查')}
                    </Button>
                    <Button
                      type="primary"
                      disabled={working}
                      onClick={() =>
                        confirm(
                          tr('启动自动执行？'),
                          tr('AI 将开发并提交当前工作区的全部改动，随后执行') +
                            ' ' +
                            (command || tr('独立审查')) +
                            tr('。合并仍需你确认。'),
                          'pipeline',
                          { body: note, team, command },
                        )
                      }
                    >
                      {tr('开发并自动审查')}
                    </Button>
                  </div>
                </>
              )}
              {t.sha && (
                <p>
                  {tr('提交')}　
                  <Typography.Text code copyable>
                    {t.sha}
                  </Typography.Text>
                </p>
              )}
              {t.command && t.sha && (
                <pre>
                  {t.passed === t.sha ? tr('✓ 已通过') : tr('待验证')}　{t.command}
                </pre>
              )}
              {t.review && (
                <>
                  <h3>{tr('审查意见')}</h3>
                  <pre>{t.review}</pre>
                </>
              )}
              {t.delivery === 'recheckFailed' && (
                <Alert
                  type="error"
                  showIcon
                  title={tr('已合并，但目标分支复测失败')}
                  description={tr('代码已合入目标分支且不会自动回滚。修正后重新运行合并后复测，通过才算已验证交付。')}
                />
              )}
              {t.delivery === 'unverified' && (
                <Alert
                  type="warning"
                  showIcon
                  title={tr('已合并，未配置复测')}
                  description={tr('此版本没有测试命令或页面验收可在目标分支重放，不显示为已验证交付。请按成果材料自行核对。')}
                />
              )}
              {stage === 'done' && (t.command || t.verifiedPreview) && (
                <Space>
                  <DeliveryTag t={t} />
                  <Button
                    disabled={working}
                    onClick={() =>
                      confirm(tr('在目标仓库运行复测？'), t.command + replay, 'recheck', {
                        sha: t.sha,
                        confirmWeb: !!t.browserRequired,
                      })
                    }
                  >
                    {tr('合并后复测')}
                  </Button>
                </Space>
              )}
              {stage === 'review' && (
                <>
                  <Space wrap>
                    {t.command && (
                      <Button
                        disabled={working}
                        onClick={() => confirm(tr('运行测试命令？'), t.command, 'check')}
                      >
                        {tr('运行测试')}
                      </Button>
                    )}
                    <Button disabled={working} onClick={() => send('review')}>
                      {tr('AI 独立审查')}
                    </Button>
                    <Button
                      disabled={working}
                      onClick={() => confirm(tr('同步目标分支？'), tr('需要重新提交审查。'), 'sync')}
                    >
                      {tr('同步目标分支')}
                    </Button>
                  </Space>
                  <Field
                    label={tr('退回意见')}
                    hint={tr('修复时只附加这里确认过的意见。请先删除日志中的密钥或其他敏感信息。')}
                  >
                    <Input.TextArea
                      disabled={working}
                      value={note}
                      maxLength={12000}
                      autoSize={{ minRows: 2, maxRows: 8 }}
                      onChange={(e) => write(e.target.value)}
                    />
                    <Space wrap>
                      {t.problem && (
                        <Button
                          size="small"
                          disabled={working}
                          onClick={() =>
                            write(
                              (
                                note +
                                ' ' +
                                tr('请排查本轮失败并修复，以下为诊断信息。') +
                                ' ' +
                                t.problem.slice(-5000)
                              )
                                .trim()
                                .slice(0, 12000),
                            )
                          }
                        >
                          {tr('引用失败日志')}
                        </Button>
                      )}
                      {t.review && (
                        <Button
                          size="small"
                          disabled={working}
                          onClick={() =>
                            write(
                              (
                                note +
                                ' ' +
                                tr('请核实并修复下列审查问题。') +
                                ' ' +
                                t.review.slice(0, 5000)
                              )
                                .trim()
                                .slice(0, 12000),
                            )
                          }
                        >
                          {tr('引用审查意见')}
                        </Button>
                      )}
                    </Space>
                  </Field>
                  <Space wrap>
                    <Button
                      disabled={working || !note.trim()}
                      onClick={() =>
                        confirm(
                          tr('让 AI 修复并复验？'),
                          tr('将意见发送给开发模型，修改后创建新的本地提交，') +
                            (t.command ? tr('执行') + ' ' + t.command + '，' : '') +
                            tr('再运行独立审查。不会自动合并。'),
                          'repair',
                          { body: note, sha: t.sha },
                        )
                      }
                    >
                      {tr('AI 修复并复验')}
                    </Button>
                    <Button
                      disabled={working || !note.trim()}
                      onClick={() => send('revise', { body: note })}
                    >
                      {tr('退回修改')}
                    </Button>
                    {t.command && (
                      <Button
                        disabled={working}
                        onClick={() =>
                          confirm(
                            tr('授权自动合并此版本？'),
                            tr('将对') +
                              ' ' +
                              t.sha.slice(0, 10) +
                              ' ' +
                              tr('运行测试、AI 审查及已启用的页面验收。全部通过后自动合并至') +
                              ' ' +
                              t.branch +
                              ' ' +
                              tr('并在目标仓库再次执行') +
                              ' ' +
                              t.command +
                              tr('。复测失败会保留本地提交。') +
                              replay,
                            'deliver',
                            { sha: t.sha, submission: t.submission, confirmWeb: !!t.browserRequired },
                          )
                        }
                      >
                        {tr('验证并自动合并')}
                      </Button>
                    )}
                    <Button
                      type="primary"
                      disabled={
                        working || !!(t.review?.trim() && !t.review.trimEnd().endsWith('VERDICT: PASS'))
                      }
                      onClick={() =>
                        confirm(
                          tr('批准并合并？'),
                          tr('将') +
                            ' ' +
                            t.sha.slice(0, 10) +
                            ' ' +
                            tr('以规范交付提交合入本地') +
                            ' ' +
                            t.branch +
                            ' ' +
                            tr('分支。'),
                          'merge',
                          { sha: t.sha, submission: t.submission },
                        )
                      }
                    >
                      {tr('批准并合并')}
                    </Button>
                  </Space>
                </>
              )}
            </>
          )}
          <Divider />
          <h3>{tr('最近活动')}</h3>
          <Log rows={t.events.slice(-3).reverse()} />
        </>
      )}
      {tab === '讨论' && !paired && dialogue}
      {(visitedLogs || tab === '运行记录') && (
        <div hidden={tab !== '运行记录'}>
          <TeamLog events={t.events} attempts={t.modelActivity} visible={tab === '运行记录'} />
        </div>
      )}
      {tab === '差异' && <Changes task={t} />}
      {tab === '预览与验收' && <Proof t={t} send={send} working={working} />}
      </div>
      {paired && (
        <div role="complementary" className="pairSide" aria-label={tr('原 TaskLead 对话')}>
          <div className="row">
            <b>{tr('原 TaskLead 对话')}</b>
            <div className="spacer" />
            {!wide && <Button onClick={() => togglePair(false)}>{tr('返回成果')}</Button>}
          </div>
          <p className="muted">{tr('追问或要求补证不会批准、合并或恢复实施。')}</p>
          {dialogue}
        </div>
      )}
      </div>
    </Drawer>
  )
}
