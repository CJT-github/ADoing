import { tr } from './language'
import React, { useContext, useState, useRef } from 'react'
import { archive, proposalArchive, download } from './records.mjs'
import { Checkbox, Input, Button, Modal, Select, Space, Tag, Typography } from 'antd'
import { Context, api, when, projectSkill } from './shared'
import { Prototype, documentFor } from './prototype'

export async function readAttachments(files, chat = false) {
  if (files.length > 5) throw Error(tr('最多选择 5 份附件'))
  return Promise.all(
    files.map(async (f) => {
      const image = ['image/jpeg', 'image/png', 'image/webp'].includes(f.type)
      if (/\.(pdf|docx?|docm|xlsx?|xlsm|pptx?|pptm|zip|rar|7z|tar|gz|bz2|xz)$/i.test(f.name.trim()))
        throw Error(tr('不支持此附件类型'))
      const limit = chat ? (image ? 5 : 1) * 1048576 : image ? 1048576 : 65536
      if (f.size > limit) throw Error(tr('文件过大 ·') + ' ' + f.name)
      if (image) {
        const reader = new FileReader()
        const image = await new Promise((ok, fail) => {
          reader.onload = () => ok(reader.result)
          reader.onerror = () => fail(reader.error)
          reader.readAsDataURL(f)
        })
        const probe = new Image()
        probe.src = image
        try {
          await probe.decode()
        } catch {
          throw Error(tr('图片加载失败') + ' · ' + f.name)
        }
        return { name: f.name, image, size: f.size }
      }
      const body = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())
      if (body.includes('\0')) throw Error(tr('不支持二进制附件'))
      return { name: f.name, body, size: f.size }
    }),
  )
}
function ImageAttachment({ t, m, index, name, preview }) {
  const { error } = useContext(Context)
  const ref = useRef(null)
  const [file, set] = useState(null)
  const [failed, fail] = useState(false)
  const read = () => api('material', { pid: t.pid, id: t.id, message: m?.id, index })
  React.useEffect(() => {
    let seq = 0
    const observer = new IntersectionObserver(([entry]) => {
      const token = ++seq
      if (!entry.isIntersecting) {
        set(null)
        return
      }
      fail(false)
      read().then(
        (data) => {
          if (token === seq) set(data)
        },
        () => {
          if (token === seq) fail(true)
        },
      )
    })
    observer.observe(ref.current)
    return () => {
      seq++
      observer.disconnect()
    }
  }, [t.id, t.pid, m?.id, index])
  return (
    <button
      type="button"
      ref={ref}
      className="image-attachment"
      title={name}
      onClick={async () => {
        try {
          preview(file || (await read()))
        } catch (e) {
          error(e)
        }
      }}
    >
      {file && !failed && <img src={file.image} alt="" onError={() => fail(true)} />}
      {failed && <small>{tr('图片加载失败')}</small>}
      <span>{name}</span>
    </button>
  )
}
export function Attachments({ t, m, files }) {
  const { error } = useContext(Context)
  const [file, preview] = useState(null)
  if (!files?.length) return null
  return (
    <>
      <Space wrap>
        {files.map((f, index) =>
          f.isImage ? (
            <ImageAttachment key={index} t={t} m={m} name={f.name} index={index} preview={preview} />
          ) : (
            <Button
              size="small"
              key={index}
              onClick={async () => {
                try {
                  preview(await api('material', { id: t.id, pid: t.pid, message: m?.id, index }))
                } catch (e) {
                  error(e)
                }
              }}
            >
              {f.once ? tr('本轮技能 ·') + ' ' : ''}
              {f.name}
            </Button>
          ),
        )}
      </Space>
      <Modal
        title={file?.name}
        open={!!file}
        footer={null}
        onCancel={() => preview(null)}
        destroyOnHidden
        width={740}
      >
        {file?.image ? (
          <img
            style={{ maxWidth: '100%' }}
            alt={file.name}
            src={file.image}
            onError={() => error(Error(tr('图片加载失败')))}
          />
        ) : (
          <>
            <Button
              onClick={() => {
                const a = document.createElement('a')
                a.href = URL.createObjectURL(new Blob([file.body], { type: 'text/plain;charset=utf-8' }))
                a.download =
                  file.name.replace(/[\\/]/g, '_') +
                  (/\.(html?|svg|xml|xhtml)$/i.test(file.name) ? '.txt' : '')
                a.click()
                setTimeout(() => URL.revokeObjectURL(a.href), 1000)
              }}
            >
              {tr('下载文本')}
            </Button>
            <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{file?.body}</pre>
          </>
        )}
      </Modal>
    </>
  )
}

export function Materials({ manage, value, change, upload, disabled, files, loading, discover }) {
  const { project, state } = useContext(Context)
  const picker = useRef(null)
  const [preview, show] = useState(null)
  const skills = state.skills.filter((s) => !s.pid || s.pid === project.id)
  return (
    <>
      {value.references?.map((f, i) => (
        <Tag
          key={i}
          closable={!disabled}
          onClose={() => change({ ...value, references: value.references.filter((_, j) => j !== i) })}
        >
          <button type="button" onClick={() => show(f)}>
            {f.name}
          </button>
        </Tag>
      ))}
      <Modal open={!!preview} footer={null} title={preview?.name} onCancel={() => show(null)} destroyOnHidden>
        {preview?.image ? (
          <img alt={preview.name} src={preview.image} style={{ maxWidth: '100%' }} />
        ) : (
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview?.body}</pre>
        )}
      </Modal>
      <div className="row">
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          onChange={(e) => {
            upload([...e.target.files])
            e.target.value = ''
          }}
        />
        <Button
          size="small"
          disabled={disabled}
          title={tr('可粘贴、拖放图片或 UTF-8 文本，会随对话发送给模型')}
          onClick={() => picker.current.click()}
        >
          {tr('附件')}
        </Button>
        <Select
          disabled={disabled}
          mode="multiple"
          allowClear
          size="small"
          maxCount={4}
          maxTagCount="responsive"
          style={{ flex: 2, minWidth: 0 }}
          placeholder={tr('@ 工作区文件 · 最多 4 份')}
          loading={loading}
          onOpenChange={discover}
          value={value.paths || []}
          onChange={(paths) => change({ ...value, paths })}
          options={files.map((value) => ({ value, label: value }))}
        />
        {manage && (
          <Button disabled={disabled} size="small" onClick={() => manage({ section: 'tasks' })}>
            {tr('项目工具')}
          </Button>
        )}
        <Select
          disabled={disabled}
          showSearch={{ optionFilterProp: 'label' }}
          size="small"
          allowClear
          style={{ flex: 1, minWidth: 100 }}
          placeholder={tr('本轮技能')}
          value={value.skill}
          onChange={(skill) =>
            change({ ...value, skill, skillRevision: skills.find((s) => s.id === skill)?.revision ?? null })
          }
          options={skills.map((s) => ({
            value: s.id,
            label: s.name + (s.pid ? ' ' + tr('· 项目') : ' ' + tr('· 全局')),
          }))}
        />
      </div>
    </>
  )
}

export function Suggestion({ m, call, busy }) {
  if (!m.suggestion) return null
  return (
    <div className="proposal">
      <b>
        {tr('建议加入项目记忆 ·')} {m.suggestion.title}
      </b>
      <p>{m.suggestion.body}</p>
      {m.decision == null ? (
        <Space>
          <Button
            type="primary"
            size="small"
            disabled={busy}
            onClick={() => call('decideNote', { message: m.id, accept: true })}
          >
            {tr('保存记忆')}
          </Button>
          <Button
            size="small"
            disabled={busy}
            onClick={() => call('decideNote', { message: m.id, accept: false })}
          >
            {tr('忽略')}
          </Button>
        </Space>
      ) : (
        <Tag>{m.decision ? tr('已保存') : tr('已忽略')}</Tag>
      )}
    </div>
  )
}

export function Snapshots({ t }) {
  const [selected, pick] = useState(null)
  const [doc, show] = useState('')
  const rows = t.snapshot ? [t.snapshot] : t.proposals || []
  if (!rows.length) return null
  const select = (id) => {
    pick(id)
    show(rows.find((s) => s.id === id)?.documents?.['tasks.md'] ? 'tasks.md' : '')
  }
  const snap = rows.find((s) => s.id === selected)
  return (
    <>
      <Button size="small" onClick={() => select(rows.at(-1).id)}>
        {tr('提案快照')}
        {rows.length > 1 ? ' · ' + rows.length : ''}
      </Button>
      <Modal
        width={800}
        open={!!snap}
        onCancel={() => pick(null)}
        title={tr('提案快照')}
        footer={null}
        destroyOnHidden
      >
        {snap && (
          <>
            <Space wrap>
              <Select
                style={{ minWidth: 260 }}
                options={[...rows].reverse().map((s) => ({ label: s.id, value: s.id }))}
                value={snap.id}
                onChange={select}
              />
              <Typography.Text copyable>{snap.id}</Typography.Text>
              <Button size="small" onClick={() => download(proposalArchive(snap), snap.id + '.zip')}>
                {tr('导出提案 ZIP')}
              </Button>
            </Space>
            <p>
              {snap.branch} · {snap.source.slice(0, 10)} · {when(snap.at)}
            </p>
            <Space wrap>
              {['', ...Object.keys(snap.documents || {})].map((name) => (
                <Button
                  size="small"
                  key={name}
                  type={doc === name ? 'primary' : 'default'}
                  onClick={() => show(name)}
                >
                  {name || tr('概要')}
                </Button>
              ))}
            </Space>
            <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: '16px 0' }}>
              {doc ? snap.documents[doc] : [snap.title, snap.goal, snap.plan, snap.command].join('\n\n')}
            </div>
            {!doc && snap.prototype && <Prototype html={snap.prototype} />}
          </>
        )}
      </Modal>
    </>
  )
}

export function Workers({ t }) {
  const w = t.workers
  if (!w?.jobs?.length) return null
  return (
    <details open={!!t.busy}>
      <summary>
        {tr('Worker 进度 ·')} {w.done?.length || 0} / {w.jobs.length}
        {w.published ? ' ' + tr('· 已写入工作区') : ''}
      </summary>
      {w.jobs.map((j, i) => (
        <p key={i}>
          {w.done?.includes(String(i)) ? (
            <Tag>{tr('已完成')}</Tag>
          ) : t.busy && w.active?.includes(i) ? (
            <Tag>{tr('执行中')}</Tag>
          ) : (
            <Tag>{tr('等待')}</Tag>
          )}
          {i + 1}. {j.title}
          <br />
          <small>
            {j.write.join(' · ')}
            {j.after?.length ? ' ' + tr('依赖') + ' ' + j.after.map((k) => k + 1).join(', ') : ''}
          </small>
        </p>
      ))}
    </details>
  )
}

export function Diagnostics({ pid }) {
  const { error } = useContext(Context)
  async function save() {
    try {
      const data = await api('diagnostics', { pid })
      download(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
        'ADoing-' + pid + '-' + Date.now() + '.json',
      )
    } catch (e) {
      error(e)
    }
  }
  return (
    <Button onClick={save} title={tr('仅包含版本、任务标识、状态、耗用量和事件统计')}>
      {tr('导出诊断摘要')}
    </Button>
  )
}

export function RecordExport({ inline = false }) {
  const { project, state, error } = useContext(Context)
  const tasks = state.tasks.filter((t) => t.pid === project.id && !t.main && !t.archived && !t.deleted)
  const [ids, pick] = useState(() => (inline ? tasks.map((t) => t.id) : null))
  const [q, search] = useState('')
  const rows = tasks.filter((t) =>
    [t.title, t.id, t.goal, t.stage, ...(t.tags || [])]
      .join(' ')
      .toLowerCase()
      .includes(q.trim().toLowerCase()),
  )
  const chosen = tasks.filter((t) => ids?.includes(t.id))
  const [include, toggle] = useState(false),
    [saving, wait] = useState(false)
  async function save() {
    wait(true)
    try {
      const stamp = new Date().toISOString().replaceAll('-', '').replaceAll(':', '').split('.')[0] + 'Z'
      const selections = []
      let size = 0
      for (const { id } of chosen) {
        const t = await api('exportRecord', { pid: project.id, id, include })
        if (t.previewSource) t.previewDocument = documentFor(t.previewSource)
        size += JSON.stringify(t).length
        if (size > 200 * 1024 * 1024) throw Error(tr('导出数据过大，请减少任务数'))
        selections.push(t)
      }
      download(archive(selections), 'adoing-tasks-' + stamp + '.zip')
    } catch (e) {
      error(e)
    } finally {
      wait(false)
    }
  }
  const content = (
    <>
      <p>{tr('每项任务包含详情与事件、消息、运行统计。输出和对话可能含有敏感信息，请核对后再分享。')}</p>
      <Input
        allowClear
        placeholder={tr('按标题、任务 ID、目标或标签搜索')}
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      <Space style={{ margin: '12px 0' }}>
        <Button size="small" onClick={() => pick(rows.map((t) => t.id))}>
          {tr('仅选当前结果')}
        </Button>
        <Button size="small" onClick={() => pick(tasks.map((t) => t.id))}>
          {tr('恢复全选')}
        </Button>
      </Space>
      <div>
        <Checkbox disabled={saving} checked={include} onChange={(e) => toggle(e.target.checked)}>
          {tr('包含附件、规划文档、受限原型和验收截图')}
        </Checkbox>
      </div>
      <div style={{ maxHeight: 350, overflow: 'auto' }}>
        {rows.map((t) => (
          <p key={t.id}>
            <Checkbox
              checked={!!ids?.includes(t.id)}
              onChange={(e) => pick(e.target.checked ? [...ids, t.id] : ids.filter((i) => i !== t.id))}
            >
              {t.title} · {t.id}
            </Checkbox>
          </p>
        ))}
      </div>
    </>
  )
  if (inline)
    return (
      <>
        {content}
        <Button type="primary" disabled={!chosen.length} loading={saving} onClick={save}>
          {tr('导出 ZIP（') + chosen.length + '）'}
        </Button>
      </>
    )
  return (
    <>
      <Button
        onClick={() => {
          toggle(false)
          pick(tasks.map((t) => t.id))
          search('')
        }}
      >
        {tr('任务执行记录')}
      </Button>
      <Modal
        title={tr('导出任务执行记录')}
        open={ids !== null}
        onCancel={() => pick(null)}
        okText={tr('导出 ZIP（') + chosen.length + '）'}
        okButtonProps={{ disabled: !chosen.length }}
        confirmLoading={saving}
        closable={!saving}
        keyboard={!saving}
        maskClosable={!saving}
        cancelButtonProps={{ disabled: saving }}
        onOk={save}
      >
        {content}
      </Modal>
    </>
  )
}

export function TeamChoice({ draft, edit }) {
  const { state, project } = useContext(Context)
  const preset = state.presets.find((p) => p.id === draft.preset)
  const base = preset?.roles || state.roles
  const pool = state.skills.filter((s) => !s.pid || s.pid === project.id)
  const changed = !!(draft.assignments || draft.skillIds)
  return (
    <details style={{ margin: '12px 0' }}>
      <summary>
        {tr('本次任务的模型与技能 ·')} {changed ? tr('已调整') : tr('默认分配')}
      </summary>
      {['lead', 'build', 'review'].map((role, i) => {
        const key = draft.assignments?.[role] ?? base[role] ?? ''
        const skills =
          draft.skillIds?.[role] ?? pool.filter((s) => projectSkill(project, s, role)).map((s) => s.id)
        return (
          <div key={role} style={{ margin: '10px 0' }}>
            <b>
              {['TaskLead', 'Worker', tr('独立审查')][i]} · {skills.length} {tr('项技能')}
            </b>
            <div className="row">
              <Select
                style={{ flex: 1, minWidth: 0 }}
                value={key}
                options={[
                  { value: '', label: role === 'lead' ? tr('跟随 Worker') : tr('本机 Codex CLI') },
                  ...state.profiles.map((p) => ({ value: p.id, label: p.name })),
                ]}
                onChange={(v) => edit({ ...draft, assignments: { ...draft.assignments, [role]: v } })}
              />
              <Select
                style={{ flex: 1, minWidth: 0 }}
                mode="multiple"
                maxTagCount="responsive"
                allowClear
                placeholder={tr('选择技能')}
                showSearch={{ optionFilterProp: 'label' }}
                options={pool.map((s) => ({
                  value: s.id,
                  label: s.name + (s.pid ? ' ' + tr('· 本项目') : ''),
                }))}
                value={skills}
                onChange={(v) => edit({ ...draft, skillIds: { ...draft.skillIds, [role]: v } })}
              />
            </div>
          </div>
        )
      })}
      <Button
        size="small"
        disabled={!changed && !draft.undo}
        onClick={() =>
          edit({
            ...draft,
            ...(changed
              ? {
                  undo: { assignments: draft.assignments, skillIds: draft.skillIds },
                  assignments: undefined,
                  skillIds: undefined,
                }
              : { ...draft.undo, undo: null }),
          })
        }
      >
        {changed ? tr('恢复默认分配') : tr('撤销恢复')}
      </Button>
    </details>
  )
}

function SkillUsage({ t }) {
  const [data, set] = useState(null)
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  React.useEffect(() => {
    let dead = false
    let timer
    async function read() {
      try {
        const next = await api('skillUsage', { id: t.id, pid: t.pid })
        if (!dead) {
          set(next)
          fail('')
        }
      } catch (err) {
        if (!dead) fail(String(err))
      }
      if (!dead && t.busy) timer = setTimeout(read, 3500)
    }
    read()
    return () => {
      dead = true
      clearTimeout(timer)
    }
  }, [t.id, t.pid, attempt, !!t.busy, t.updated && !t.busy ? t.updated : 0])
  const rows = [...(data?.rows || [])].reverse()
  return (
    <section data-skill-history="">
      <Space>
        <b>{tr('已用技能')} · {rows.length}</b>
        <Button size="small" onClick={() => retry(attempt + 1)}>
          {tr(error ? '重试' : '刷新技能')}
        </Button>
      </Space>
      {error && <div role="alert">{error}</div>}
      {data?.legacy && <p>{tr('旧版本未记录技能读取情况')}</p>}
      {data?.truncated && <p>{tr('只保留最近 250 条记录')}</p>}
      {!!rows.length && <p className="muted">{tr('仅记录已发送的资料，不代表模型采纳了内容。')}</p>}
      <div className="memory-list">
        {rows.map((r) => (
          <details className="skill-path" key={[r.run,r.actor,r.id,r.path,r.source,r.revision].join('/')} data-skill-source={r.source}>
            <summary>
              {r.name} · {tr({ user: '用户引用', delegated: '负责人委派', read: '主动读取' }[r.source])} · {tr(r.actor)}
            </summary>
            <p>{r.path}</p>
            <p>{tr('版本')} · {r.revision || '—'}　{when(r.at)}</p>
            <small>{r.run}</small>
          </details>
        ))}
      </div>
    </section>
  )
}

export function MemoryUsage({ t }) {
  const [open, show] = useState(false)
  const [result, update] = useState(null)
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  React.useEffect(() => {
    if (!open) return
    let dead = false
    let timer
    async function read() {
      try {
        const data = await api('memoryUsage', { pid: t.pid, id: t.id })
        if (!dead) {
          update(data)
          fail('')
        }
      } catch (e) {
        if (!dead) fail(String(e))
      }
      if (!dead && t.busy) timer = setTimeout(read, 3500)
    }
    read()
    return () => {
      dead = true
      clearTimeout(timer)
    }
  }, [open, t.id, t.pid, attempt, !!t.busy, t.updated && !t.busy ? t.updated : 0])
  const rows = (result?.rows || []).slice().reverse()
  const title = tr(t.main ? '会话记忆' : '使用的资料')
  return (
    <>
      <Button type="link" size="small" onClick={() => show(true)}>
        {title}
      </Button>
      <Modal title={title} width={690} open={open} onCancel={() => show(false)} footer={null}>
        {open && !t.main && <SkillUsage key={t.id} t={t} />}
        {error && (
          <div role="alert">
            {result && tr('刷新失败，显示上次结果')} {error}
          </div>
        )}
        <Button size="small" onClick={() => retry(attempt + 1)}>
          {tr(error ? '重试' : '刷新')}
        </Button>
        {result?.legacy && <p>{tr('旧快照的自动加载情况未知')}</p>}
        {result?.truncated && <p>{tr('只保留最近 250 条记录')}</p>}
        {result && (
          <p>
            {tr('已用记忆')} · {rows.filter((n) => n.source !== 'index').length}　{tr('索引可见')} ·{' '}
            {rows.filter((n) => n.source === 'index').length}
          </p>
        )}
        <div className="memory-list">
          {rows.map((n) => {
            const current = result?.current?.find(
              (x) => x.id === n.id && x.pid === n.pid && x.role === n.role,
            )
            return (
              <article
                key={[n.run, n.actor, n.source, n.id, n.updated].join('/')}
                data-memory-source={n.source}
              >
                <b>
                  {tr({ auto: '自动加载', read: '主动读取', index: '索引可见' }[n.source])} · {n.title}
                </b>
                <p>
                  {tr(n.actor)} · {tr(n.pid ? '项目' : '全局')} · {when(n.at)}
                </p>
                {n.source !== 'index' && (
                  <details>
                    <summary>{tr('当时版本')}</summary>
                    <pre className="recordText">{n.body}</pre>
                  </details>
                )}
                {current && (
                  <details>
                    <summary>{tr('当前条目')}</summary>
                    <b>{current.title}</b>
                    <pre className="recordText">{current.body}</pre>
                  </details>
                )}
              </article>
            )
          })}
        </div>
      </Modal>
    </>
  )
}
