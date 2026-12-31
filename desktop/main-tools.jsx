import React, { useContext, useState } from 'react'
import { Modal, Button, Input, Select, Space, Tag, Empty, Segmented } from 'antd'
import { Context, stages, projectSkill } from './shared'
import { tr } from './language'

function TaskEntry({ row, pending, execute }) {
  const { modal, run } = useContext(Context)
  const [tags, edit] = useState(row.tags || [])
  const data = { id: row.id, pid: row.pid, updated: row.updated }
  async function apply(op) {
    const purge = op === 'purge'
    const title = {
      trash: '移到回收站',
      restore: '恢复任务',
      resume: '恢复并继续',
      purge: '永久删除任务记录、运行日志和专属截图？',
    }[op]
    const confirmed = await modal.confirm({
      title: tr(title),
      content: (
        <>
          <b>
            {row.title} · {row.id}
          </b>
          <p>
            {tr(
              purge
                ? '将永久删除任务条目、执行、检查、监视快照和执行事件，无法恢复。对话、消息、已接受附件、其他任务的引用、工作区、分支和已合并代码仍保留。'
                : op === 'resume'
                  ? '恢复后重新检查继续条件。检查失败时保留已恢复的任务。'
                  : op === 'trash'
                    ? '会停止该任务和预览，保留历史与工作区。'
                    : '只恢复记录，不启动执行。',
            )}
          </p>
        </>
      ),
      okText: tr(purge ? '我已了解此操作不可撤销' : title),
      okButtonProps: { danger: purge || op === 'trash' },
    })
    if (!confirmed) return
    await execute(async () => {
      if (op === 'trash') return run('trash', { ...data, life: row.life ?? 0, request: crypto.randomUUID() })
      if (purge) return run('purge', { ...data, confirm: row.id })
      const restored = await run('restore', data, tr('任务已恢复'))
      if (restored && op === 'resume' && restored.paused && !restored.question)
        return run('resume', { ...data, updated: restored.updated })
    })
  }
  return (
    <article data-main-task={row.id}>
      <b>{row.title}</b> <Tag>{tr(row.deleted ? '回收站' : '任务看板')}</Tag> {stages[row.stage]}
      <p>
        <code>{row.id}</code> · {row.goal?.slice(0, 250)}
      </p>
      <div className="row">
        <Select
          mode="tags"
          style={{ flex: 1 }}
          value={tags}
          disabled={pending || !!row.busy}
          onChange={edit}
          maxCount={12}
          placeholder={tr('任务标签')}
        />
        <Button
          disabled={pending || !!row.busy || JSON.stringify(tags) === JSON.stringify(row.tags || [])}
          onClick={() => execute(() => run('tags', { ...data, tags }, tr('已更新标签')))}
        >
          {tr('保存标签')}
        </Button>
      </div>
      <Space wrap style={{ marginTop: 12 }}>
        {row.deleted ? (
          <>
            <Button disabled={pending} onClick={() => apply('restore')}>
              {tr('恢复任务')}
            </Button>
            {row.paused && !row.question && (
              <Button disabled={pending} onClick={() => apply('resume')}>
                {tr('恢复并继续')}
              </Button>
            )}
            <Button disabled={pending} danger onClick={() => apply('purge')}>
              {tr('永久删除')}
            </Button>
          </>
        ) : (
          <Button disabled={pending || !!row.trashing} onClick={() => apply('trash')}>
            {tr('移到回收站')}
          </Button>
        )}
      </Space>
    </article>
  )
}

export function MainTools({ t, manager, close, useOnce }) {
  const { state, project, run, modal } = useContext(Context)
  const [q, search] = useState(manager.query || '')
  const [section, switchTo] = useState(manager.section)
  const [pending, wait] = useState(false)
  const [scope, filter] = useState('all')
  const [candidates, discovered] = useState([])
  const available = candidates.filter((s) => !state.skills.some((x) => !x.pid && x.source === s.source))
  const skills = state.skills.filter((s) => !s.pid || s.pid === t.pid)
  const matches = (...fields) => fields.join(' ').toLowerCase().includes(q.trim().toLowerCase())
  const items =
    section === 'tasks'
      ? state.tasks.filter(
          (r) =>
            !r.main &&
            r.pid === t.pid &&
            (scope === 'all' || !!r.deleted === (scope === 'trash')) &&
            matches(r.id, r.title, r.goal, ...(r.tags || [])),
        )
      : skills.filter((s) => matches(s.id, s.name, s.source))
  async function execute(fn) {
    wait(true)
    try {
      await fn()
    } finally {
      wait(false)
    }
  }
  async function loadSource(s, enable) {
    const previous = Object.hasOwn(project.mainSkills || {}, s.name) ? project.mainSkills[s.name] : null
    const old = skills.filter((x) => x.name === s.name && projectSkill(project, x, 'plan'))
    const title = tr(enable ? '加载并启用' : '仅加载到全局库')
    if (
      !(await modal.confirm({
        title,
        content: (
          <div className="skill-path">
            {enable &&
              old.map((x) => (
                <p key={x.id}>
                  {tr('将替换')} · {x.source || x.id}
                </p>
              ))}
            <b>{s.name}</b>
            <p>{s.source}</p>
            <p>{tr('全局加载可能恢复已有引用。不会发送消息。')}</p>
            {enable && <p>{project.name} · Main</p>}
          </div>
        ),
      }))
    )
      return
    await execute(() =>
      run(
        'configureSources',
        {
          add: [s],
          remove: [],
          enable: enable ? { id: t.id, pid: project.id, previous } : undefined,
        },
        tr(enable ? '已加载并启用' : '已加载'),
      ),
    )
  }
  async function choose(s, previous) {
    const remove = s.id === previous
    const old = skills.find((x) => x.id === previous)
    const title = tr(remove ? '取消本项目指定' : '为本项目 Main 启用')
    if (
      !(await modal.confirm({
        title,
        content: (
          <>
            {previous && !remove && (
              <p>
                {tr('将替换')} · {old?.source || old?.name || previous}
              </p>
            )}
            <b>{s.name}</b>
            <p>{s.source || s.id}</p>
            {tr('仅影响当前项目，下一轮请求生效。')}
          </>
        ),
      }))
    )
      return
    await execute(() =>
      run(
        'mainSkill',
        { id: t.id, pid: t.pid, name: s.name, skill: remove ? '' : s.id, revision: s.revision, previous },
        tr('已更新分配'),
      ),
    )
  }
  return (
    <Modal className="main-tools" open title={tr('项目工具')} onCancel={close} footer={null} width={700}>
      <Space wrap>
        <Segmented
          value={section}
          options={[
            { value: 'tasks', label: tr('任务') },
            { value: 'skills', label: tr('技能库') },
          ]}
          onChange={(s) => {
            search('')
            switchTo(s)
          }}
        />
        {section === 'skills' && (
          <Button
            disabled={pending}
            onClick={() => execute(async () => discovered((await run('scan')) || []))}
          >
            {tr('查找全局技能')}
          </Button>
        )}
        {section === 'tasks' && (
          <Segmented
            value={scope}
            onChange={filter}
            options={[
              { value: 'all', label: tr('全部') },
              { value: 'active', label: tr('任务看板') },
              { value: 'trash', label: tr('回收站') },
            ]}
          />
        )}
      </Space>
      <Input
        value={q}
        allowClear
        style={{ marginBlock: 12 }}
        onChange={(e) => search(e.target.value)}
        placeholder={tr('按名称、编号或来源查找')}
      />
      <div className="memory-list">
        {section === 'skills' &&
          available
            .filter((s) => matches(s.name, s.source))
            .map((s) => (
              <article key={s.source} data-main-source="" className="skill-path">
                <b>{s.name}</b> <Tag>{tr('待加载')}</Tag>
                <p>{s.source}</p>
                <details>
                  <summary>{tr('查看说明')}</summary>
                  <pre className="recordText">{s.body}</pre>
                </details>
                <Space wrap style={{ marginTop: 10 }}>
                  <Button disabled={pending} onClick={() => loadSource(s, false)}>
                    {tr('仅加载到全局库')}
                  </Button>
                  <Button disabled={pending} onClick={() => loadSource(s, true)}>
                    {tr('加载并启用')}
                  </Button>
                </Space>
              </article>
            ))}
        {!items.length && !(section === 'skills' && available.some((s) => matches(s.name, s.source))) && (
          <Empty />
        )}
        {items.map((s) => {
          if (section === 'tasks')
            return <TaskEntry key={s.id + '-' + s.updated} row={s} execute={execute} pending={pending} />
          const previous = Object.hasOwn(project.mainSkills || {}, s.name) ? project.mainSkills[s.name] : ''
          const active = projectSkill(project, s, 'plan')
          return (
            <article key={s.id} data-main-skill={s.id}>
              <b>{s.name}</b> <Tag>{tr(s.pid ? '项目' : '全局')}</Tag>
              {active && <Tag color="blue">{tr('已启用')}</Tag>}
              <p>{s.source || s.id}</p>
              <details>
                <summary>{tr('查看说明')}</summary>
                <pre className="recordText">{s.body}</pre>
              </details>
              <Space wrap style={{ marginTop: 10 }}>
                <Button disabled={pending} onClick={() => useOnce(s)}>
                  {tr('仅本次使用')}
                </Button>
                <Button disabled={pending} onClick={() => choose(s, previous)}>
                  {tr(s.id === previous ? '取消本项目指定' : '为本项目 Main 启用')}
                </Button>
              </Space>
            </article>
          )
        })}
      </div>
    </Modal>
  )
}
