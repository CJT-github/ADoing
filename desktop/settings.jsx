import { ImportSkill, SkillFiles, GlobalSources, skillSource, SourceFilter } from './skill-files'
import { tr, Language } from './language'
import { About, ServiceLogs } from './observability'
import logo from './logo.svg'
import { Diagnostics, RecordExport } from './interaction'
import React, { useState, useContext } from 'react'
import {
  Alert,
  Button,
  Select,
  Input,
  Space,
  Checkbox,
  Popconfirm,
  Empty,
  Tag,
  Switch,
  Divider,
  AutoComplete,
  Modal,
} from 'antd'
import { PlusOutlined, EditOutlined, DeleteOutlined } from '@ant-design/icons'
import { Context, roles, Field, api, projectSkill, skillFields } from './shared'
const options = Object.keys(roles).map((value) => ({
  value,
  get label() {
    return roles[value]
  },
}))
const kinds = [
  ['codex', 'Codex CLI'],
  ['chat', 'OpenAI 兼容 · Chat Completions'],
  ['responses', 'Responses API'],
  ['anthropic', 'Anthropic Messages'],
].map(([value, label]) => ({ value, label }))
const emptySkill = { pid: '', enabled: false, name: '', body: '', roles: [] }
const templates = [
  ['OpenAI', 'chat', 'https://api.openai.com/v1'],
  ['Responses', 'responses', 'https://api.openai.com/v1'],
  ['Anthropic', 'anthropic', 'https://api.anthropic.com/v1'],
  ['Ollama', 'chat', 'http://127.0.0.1:11434/v1'],
  ['LM Studio', 'chat', 'http://127.0.0.1:1234/v1'],
]
function RemoveProfile({ p, onClose }) {
  const { state, run } = useContext(Context)
  const [sure, confirm] = useState(false)
  const assigned = Object.values(state.roles || {}).includes(p.id)
  const last = state.profiles.length <= 1
  const bound = state.tasks.filter(
    (t) => !t.deleted && Object.values(t.assignment?.roles || {}).includes(p.id),
  ).length
  const presets = (state.presets || []).filter((r) => Object.values(r.roles || {}).includes(p.id))
  return (
    <Modal
      open
      title={tr('删除模型连接')}
      onCancel={onClose}
      okText={tr('删除')}
      okButtonProps={{ danger: true, disabled: !sure || assigned || last, 'data-remove-profile': '' }}
      onOk={async () => {
        if (
          await run(
            'removeProfile',
            { id: p.id, confirm: p.id, version: p.version ?? null },
            tr('已删除连接'),
          )
        )
          onClose()
      }}
    >
      <p>
        <b className="wrap">{p.name}</b>
      </p>
      <p className="wrap">
        {p.model} · {p.base || 'Codex CLI'}
      </p>
      {last && <Alert type="warning" showIcon title={tr('最后一条连接须先添加替代')} />}
      {assigned && <Alert type="warning" showIcon title={tr('默认模型或角色单独指定的连接须先调整分配')} />}
      <p>{tr('删除会移除所有项目共用的连接及本地 Key，不撤销供应商 Key。历史、用量和在途调用保留。')}</p>
      {(bound > 0 || presets.length > 0) && (
        <p>
          {tr('仍绑定此连接')}：{bound} {tr('个任务')} · {presets.length} {tr('个执行方案')}。
          {tr('它们不会自动改用其他模型，之后需要此连接时会明确报错。')}
        </p>
      )}
      <Checkbox
        data-confirm-remove=""
        checked={sure}
        disabled={assigned || last}
        onChange={(e) => confirm(e.target.checked)}
      >
        {tr('我已核对，确认删除此连接')}
      </Checkbox>
    </Modal>
  )
}
const windows = [128000, 256000, 512000, 1000000]
const fmt = (n) =>
  n >= 1000000 && n % 1000000 === 0 ? n / 1000000 + 'M' : n % 1000 === 0 ? n / 1000 + 'K' : String(n)
function WindowPicker({ value, onChange, auto }) {
  const [custom, setCustom] = useState(value != null && !windows.includes(value))
  const preset = custom ? 'custom' : value == null ? (auto ? 'auto' : 256000) : value
  return (
    <Space.Compact>
      <Select
        style={{ width: 150 }}
        data-window-select=""
        value={preset}
        onChange={(v) => {
          setCustom(v === 'custom')
          if (v !== 'custom') onChange(v === 'auto' ? null : v)
        }}
        options={[
          ...(auto ? [{ value: 'auto', label: tr('自动') }] : []),
          ...windows.map((w) => ({ value: w, label: fmt(w) })),
          { value: 'custom', label: tr('自定义') },
        ]}
      />
      {preset === 'custom' && (
        <Input
          style={{ width: 140 }}
          data-window-custom=""
          value={value ?? ''}
          onChange={(e) => onChange(/^\d+$/.test(e.target.value) ? Number(e.target.value) : null)}
          suffix="tokens"
        />
      )}
    </Space.Compact>
  )
}
function ContextSettings() {
  const { state, run } = useContext(Context)
  const saved = state.context || { window: 256000, compress: true, ratio: 80 }
  const [open, show] = useState(false)
  const [draft, edit] = useState(saved)
  if (!open)
    return (
      <Button
        data-context-edit=""
        onClick={() => {
          edit(saved)
          show(true)
        }}
      >
        {tr('编辑上下文设置')}
      </Button>
    )
  const ratioPreset = draft.customRatio || ![80, 90].includes(draft.ratio) ? 'custom' : draft.ratio
  return (
    <div className="contextSettings" data-context-form="">
      <Field
        label={tr('默认上下文窗口')}
        hint={tr('K 表示 1,000，M 表示 1,000,000。请按服务可用容量设置，手动指定不会扩大上游限制。')}
      >
        <WindowPicker value={draft.window} onChange={(window) => edit({ ...draft, window })} />
      </Field>
      <Checkbox checked={draft.compress} onChange={(e) => edit({ ...draft, compress: e.target.checked })}>
        {tr('自动压缩较早内容')}
      </Checkbox>
      {draft.compress && (
        <Field
          label={tr('触发比例')}
          hint={
            tr('预计在以下用量时整理较早内容：') +
            ' ' +
            Math.floor(((draft.window || 0) * (draft.ratio || 0)) / 100).toLocaleString() +
            ' tokens'
          }
        >
          <Space.Compact>
            <Select
              style={{ width: 120 }}
              value={ratioPreset}
              onChange={(v) =>
                edit({ ...draft, customRatio: v === 'custom', ratio: v === 'custom' ? draft.ratio : v })
              }
              options={[
                { value: 80, label: '80%' },
                { value: 90, label: '90%' },
                { value: 'custom', label: tr('自定义') },
              ]}
            />
            {ratioPreset === 'custom' && (
              <Input
                style={{ width: 90 }}
                data-ratio-custom=""
                value={draft.ratio ?? ''}
                onChange={(e) =>
                  edit({ ...draft, ratio: /^\d+$/.test(e.target.value) ? Number(e.target.value) : null })
                }
                suffix="%"
              />
            )}
          </Space.Compact>
        </Field>
      )}
      <Space>
        <Button onClick={() => show(false)}>{tr('取消')}</Button>
        <Button
          type="primary"
          data-context-save=""
          disabled={!draft.window || (draft.compress && !(draft.ratio >= 1 && draft.ratio <= 99))}
          onClick={async () => {
            const { customRatio, ...values } = draft
            if (
              await run('contextSettings', { ...values, version: saved.version ?? 0 }, tr('已保存上下文设置'))
            )
              show(false)
          }}
        >
          {tr('保存')}
        </Button>
      </Space>
    </div>
  )
}
function Models() {
  const [preset, label] = useState('')
  const { state, run } = useContext(Context)
  const [row, set] = useState(),
    [map, assign] = useState(state.roles),
    [loading, busy] = useState(''),
    [list, models] = useState([]),
    [status, show] = useState(null),
    [removing, remove] = useState(null)
  const epoch = React.useRef(0)
  const feedback = React.useRef(null)
  React.useEffect(() => {
    if (status) feedback.current?.scrollIntoView({ block: 'nearest' })
  }, [status])
  const reset = () => {
    epoch.current++
    busy('')
    show(null)
  }
  const edit = (x) => {
    reset()
    set(x)
    models([])
  }
  const change = (k, v) => {
    reset()
    if (['kind', 'base', 'key', 'clear', 'anthropicBearer'].includes(k)) models([])
    set({
      ...row,
      [k]: v,
      ...(['base', 'model', 'kind'].includes(k) && row[k] !== v ? { vision: false } : {}),
      ...(k === 'base' && row.key ? { key: '' } : {}),
      ...(k === 'key' && v ? { clear: false } : {}),
      ...(k === 'clear' && v ? { key: '' } : {}),
    })
  }
  const check = async (p, op) => {
    const token = ++epoch.current
    busy((p.id || '') + op)
    show(null)
    const started = performance.now()
    try {
      const res = await api(op, op === 'diagnose' ? {} : { id: p.id, draft: row })
      if (token !== epoch.current) return
      const elapsed = Math.round(performance.now() - started) + ' ms'
      if (op === 'models') {
        set(p)
        models(res.map((value) => ({ value })))
        show({
          title: tr('已获取') + ' ' + res.length + ' ' + tr('个模型 ·') + ' ' + elapsed,
          description: tr('点击模型 ID 输入框选择，或输入关键字筛选。'),
        })
      } else
        show({
          title:
            (op === 'diagnose' ? tr('本机检查完成') : tr('连接成功')) +
            ' · ' +
            elapsed +
            (res.tokens ? ' · ' + res.tokens + ' tokens' : ''),
          description: res.answer,
        })
    } catch (e) {
      if (epoch.current === token) show({ failed: true, title: tr('检查未通过'), description: String(e) })
    } finally {
      if (epoch.current === token) busy('')
    }
  }
  const result = status && (
    <div ref={feedback}>
      <Alert
        showIcon
        type={status.failed ? 'error' : 'success'}
        title={status.title}
        description={status.description}
        style={{ margin: '14px 0' }}
      />
    </div>
  )
  const diagnose = (
    <Button disabled={!!loading} loading={loading === 'diagnose'} onClick={() => check({}, 'diagnose')}>
      {tr('检查本机 Codex')}
    </Button>
  )
  if (row)
    return (
      <>
        <h3>{row.id ? tr('编辑配置') : tr('添加模型')}</h3>
        {row.id &&
          (() => {
            const latest = state.profiles.find((x) => x.id === row.id)
            if (!latest)
              return <Alert type="error" showIcon title={tr('该模型连接已删除，请重新读取后再保存')} />
            if ((latest.version ?? null) === (row.version ?? null)) return null
            return (
              <Alert
                type="warning"
                showIcon
                title={tr('模型配置已被其他窗口修改，请重新读取并核对后再保存')}
                action={
                  <Button size="small" onClick={() => edit(latest)}>
                    {tr('重新读取')}
                  </Button>
                }
              />
            )
          })()}
        {!row.id && (
          <Space wrap>
            {templates.map(([label, kind, base]) => (
              <Button
                key={label}
                size="small"
                onClick={() => edit({ name: row.name || label, kind, base, key: '', model: '' })}
              >
                {label}
              </Button>
            ))}
          </Space>
        )}
        <Field label={tr('名称')}>
          <Input
            value={row.name || ''}
            onChange={(e) => change('name', e.target.value)}
            placeholder={tr('自定义名称')}
          />
        </Field>
        <Field label={tr('服务类型')}>
          <Select
            value={row.kind}
            options={kinds.map((x) => ({ ...x, label: tr(x.label) }))}
            onChange={(v) => change('kind', v)}
          />
        </Field>
        {row.kind !== 'codex' && (
          <>
            <Field
              label={tr('API 根地址')}
              hint={tr('请保留版本前缀，如 /v1。也可粘贴完整接口地址。仅支持 HTTPS 或本机 HTTP。')}
            >
              <Input
                placeholder={row.kind === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1'}
                value={row.base || ''}
                onChange={(e) => change('base', e.target.value)}
              />
            </Field>
            {row.kind === 'anthropic' && (
              <Checkbox checked={!!row.anthropicBearer} onChange={(e) => change('anthropicBearer', e.target.checked)}>
                {tr('使用 Bearer 令牌（默认使用 x-api-key）')}
              </Checkbox>
            )}
            <Field
              label="API Key"
              hint={tr(
                '支持普通密钥或完整环境变量引用，如 ${OPENAI_API_KEY}。请仅填写可信服务地址，修改地址后需要重填。',
              )}
            >
              <Input.Password
                autoComplete="new-password"
                value={row.key || ''}
                onChange={(e) => change('key', e.target.value)}
                placeholder={row.hasKey ? tr('已保存，留空保持原值') : tr('本机服务可留空')}
              />
            </Field>
            {row.hasKey && (
              <Checkbox checked={row.clear} onChange={(e) => change('clear', e.target.checked)}>
                {tr('移除已保存的密钥')}
              </Checkbox>
            )}
          </>
        )}
        {row.kind !== 'codex' && (
          <Field label={tr('上下文窗口')} hint={tr('自动：优先采用已知模型的窗口，未知时使用默认值。')}>
            <WindowPicker auto value={row.window ?? null} onChange={(v) => change('window', v)} />
          </Field>
        )}
        <Field label={tr('模型 ID')}>
          <AutoComplete
            showSearch={{
              filterOption: (q, item) => item.value.toLowerCase().includes(q.toLowerCase()),
            }}
            id="profile-model"
            value={row.model || ''}
            onChange={(v) => change('model', v)}
            placeholder={row.kind === 'codex' ? tr('留空使用 CLI 默认模型') : tr('填写服务端模型 ID')}
            options={list}
          />
        </Field>
        <Checkbox
          data-vision=""
          checked={row.vision ?? row.kind === 'codex'}
          onChange={(e) => change('vision', e.target.checked)}
        >
          {tr('此模型支持视觉输入，允许发送图片')}
        </Checkbox>
        {row.kind === 'codex' ? (
          <Field label={tr('环境检查')} hint={tr('仅检查 CLI 版本与登录状态，不调用模型。')}>
            {diagnose}
          </Field>
        ) : (
          <>
            <Checkbox checked={!!row.stream} onChange={(e) => change('stream', e.target.checked)}>
              {tr('使用流式响应（SSE）')}
            </Checkbox>
            <Checkbox checked={!!row.nativeTools} onChange={(e) => change('nativeTools', e.target.checked)}>
              {tr('原生工具调用（需同时在项目设置中允许只读工具）')}
            </Checkbox>
            <Field
              label={tr('连接检查')}
              hint={tr('无需保存即可获取模型。测试连接仅发送简短问候，可能产生少量费用。')}
            >
              <Space>
                <Button
                  disabled={!!loading || !row.base?.trim()}
                  loading={loading === (row.id || '') + 'models'}
                  onClick={() => check(row, 'models')}
                >
                  {tr('获取模型列表')}
                </Button>
                <Button
                  disabled={!!loading || !row.base?.trim() || !row.model?.trim()}
                  loading={loading === (row.id || '') + 'testProfile'}
                  onClick={() => check(row, 'testProfile')}
                >
                  {tr('测试连接')}
                </Button>
              </Space>
            </Field>
          </>
        )}
        {result}
        <Divider />
        <Space>
          <Button onClick={() => edit(null)}>{tr('取消')}</Button>
          <Button
            type="primary"
            disabled={
              !!loading ||
              !row.name?.trim() ||
              (row.kind !== 'codex' && (!row.base?.trim() || !row.model?.trim()))
            }
            onClick={async () => {
              const { hasKey, keyFile, ...form } = row
              if (
                await run(
                  'profile',
                  { ...form, profileId: row.id, version: row.version ?? null },
                  tr('已保存'),
                )
              )
                edit(null)
            }}
          >
            {tr('保存配置')}
          </Button>
        </Space>
      </>
    )
  const choices = [
    { value: '', label: tr('本机 Codex CLI · 默认') },
    ...state.profiles.map((x) => ({ value: x.id, label: x.name + ' · ' + (x.model || tr('默认')) })),
  ]
  return (
    <>
      <Alert
        type="info"
        showIcon
        action={diagnose}
        title={tr('默认使用本机 Codex CLI 登录')}
        description={tr('使用 API 时，任务、项目说明、已启用技能及相关仓库内容将发送给所选服务。')}
      />
      {result}
      <div className="row">
        <h3>{tr('角色分配')}</h3>
        <div className="spacer" />
        <Button icon={<PlusOutlined />} onClick={() => edit({ kind: 'chat' })}>
          {tr('添加模型')}
        </Button>
      </div>
      {state.profiles.length > 0 && (
        <Space wrap>
          <Button onClick={() => assign(Object.fromEntries(Object.keys(roles).map((role) => [role, ''])))}>
            {tr('还原默认')}
          </Button>
          <Select
            placeholder={tr('所有角色使用同一模型')}
            style={{ width: 250 }}
            value={null}
            options={choices.slice(1)}
            onChange={(id) => assign({ plan: id, lead: id, build: id, review: id })}
          />
        </Space>
      )}
      {options.map((o) => (
        <Field key={o.value} label={o.label}>
          <Select
            value={map[o.value] || ''}
            onChange={(v) => assign({ ...map, [o.value]: v })}
            options={
              o.value === 'lead'
                ? [{ value: '', label: tr('跟随开发执行模型') }, ...choices.slice(1)]
                : choices
            }
          />
        </Field>
      ))}
      <Space>
        <Button
          type="primary"
          data-save-roles=""
          onClick={() => run('roles', { ...map, rolesVersion: state.rolesVersion ?? null }, tr('已更新分配'))}
        >
          {tr('保存分配')}
        </Button>
        <Button onClick={() => assign(state.roles)}>{tr('重新读取分配')}</Button>
      </Space>
      <Field label={tr('将当前分配保存为执行方案')} hint={tr('新建任务时可选择使用。')}>
        <Space.Compact block>
          <Input value={preset} onChange={(e) => label(e.target.value)} placeholder={tr('方案名称')} />
          <Button
            disabled={!preset.trim()}
            onClick={async () => {
              if (await run('preset', { ...map, name: preset })) label('')
            }}
          >
            {tr('另存方案')}
          </Button>
        </Space.Compact>
      </Field>
      {state.presets?.map((r) => (
        <div className="row step" key={r.id}>
          <b>{r.name}</b>
          <div className="spacer" />
          <Button
            onClick={() => {
              assign(r.roles)
              label(r.name)
            }}
          >
            {tr('载入')}
          </Button>
          <Popconfirm
            title={tr('用上方分配和名称更新此方案？')}
            onConfirm={() =>
              run(
                'preset',
                { ...map, name: preset || r.name, id: r.id, updated: r.updated },
                tr('已更新方案'),
              )
            }
          >
            <Button>{tr('更新')}</Button>
          </Popconfirm>
          <Popconfirm title={tr('删除该方案？')} onConfirm={() => run('removePreset', { id: r.id })}>
            <Button icon={<DeleteOutlined />} />
          </Popconfirm>
        </div>
      ))}
      <Divider />
      <ContextSettings />
      <Divider />
      <div className="row">
        <h3>{tr('模型库')}</h3>
        <div className="spacer" />
        <small>{tr('添加后请保存角色分配')}</small>
      </div>
      {removing && <RemoveProfile p={removing} onClose={() => remove(null)} />}
      {state.profiles.map((p) => (
        <article key={p.id}>
          <strong>{p.name}</strong>　<Tag>{p.kind}</Tag>
          {p.stream && p.kind !== 'codex' && <Tag>SSE</Tag>}
          {(p.vision ?? p.kind === 'codex') && <Tag>{tr('视觉输入')}</Tag>}
          {p.hasKey && <Tag className="verified">{tr('✓ 已保存密钥')}</Tag>}
          <p>
            {p.model}　{p.base}
          </p>
          {p.kind !== 'codex' && p.effectiveWindow && (
            <small className="muted" data-window-info="">
              {tr('上下文窗口')} {fmt(p.effectiveWindow)} ·{' '}
              {p.windowSource === 'connection'
                ? tr('单独指定')
                : p.windowSource === 'catalog'
                  ? tr('模型目录')
                  : tr('默认值')}
            </small>
          )}
          <Space wrap>
            {p.kind !== 'codex' && (
              <>
                <Button loading={loading === p.id + 'testProfile'} onClick={() => check(p, 'testProfile')}>
                  {tr('测试连接')}
                </Button>
                <Button loading={loading === p.id + 'models'} onClick={() => check(p, 'models')}>
                  {tr('获取模型列表')}
                </Button>
              </>
            )}
            <Button onClick={() => edit(p)}>{tr('编辑')}</Button>
            <Button danger data-profile-remove={p.id} onClick={() => remove(p)}>
              {tr('删除')}
            </Button>
          </Space>
        </article>
      ))}
    </>
  )
}
function SkillMatrix({ items, actions, browse }) {
  const { state, project, modal, run } = useContext(Context)
  const [pending, wait] = useState(false)
  const labels = { plan: 'Main', lead: 'TaskLead', build: 'Worker' }
  const path = (s) => (s.source || s.id) + ' · ' + tr(s.pid ? '本项目' : '全局')
  async function assign(item, role, active) {
    const map = project[skillFields[role]] || {}
    const previous = Object.hasOwn(map, item.name) ? map[item.name] : null
    const others = state.skills.filter(
      (s) =>
        (!s.pid || s.pid === project.id) &&
        s.name === item.name &&
        s.id !== item.id &&
        projectSkill(project, s, role),
    )
    wait(true)
    try {
      if (
        others.length &&
        !(await modal.confirm({
          title: labels[role] + ' · ' + item.name,
          content: (
            <div className="skill-path">
              <b>{tr('将替换')}</b>
              {others.map((s) => (
                <p key={s.id}>{path(s)}</p>
              ))}
              <b>{active ? tr('新来源') : tr('取消此角色的同名分配')}</b>
              {active && <p>{path(item)}</p>}
            </div>
          ),
        }))
      )
        return
      await run('roleSkill', {
        pid: project.id,
        role,
        skill: item.id,
        name: item.name,
        revision: item.revision,
        previous,
        active,
      })
    } finally {
      wait(false)
    }
  }
  if (!items.length) return null
  return (
    <div className="skill-matrix">
      <p className="muted">{tr('勾选立即保存到本项目，覆盖同名技能的默认分配。')}</p>
      <div className="skill-head">
        <b>{tr('技能名称')}</b>
        {Object.values(labels).map((label) => (
          <b key={label}>{label}</b>
        ))}
      </div>
      {items.map((s) => (
        <div key={s.id} className="skill-line">
          <div className="skill-path">
            {browse ? (
              <button className="skill-title" onClick={() => browse(s)}>
                {s.name}
              </button>
            ) : (
              <strong>{s.name}</strong>
            )}{' '}
            <Tag>{tr(s.pid ? '本项目' : '全局')}</Tag>
            <details>
              <summary>{tr('查看说明')}</summary>
              <small>{s.source || s.id}</small>
              <pre className="recordText">{s.body}</pre>
            </details>
          </div>
          {Object.entries(labels).map(([role, label]) => (
            <div key={role} data-skill-choice={s.id + '-' + role}>
              <Checkbox
                disabled={pending || project.stopped}
                checked={projectSkill(project, s, role)}
                aria-label={s.name + ' · ' + label}
                onChange={(e) => assign(s, role, e.target.checked)}
              >
                <span className="role-label">{label}</span>
              </Checkbox>
            </div>
          ))}
          {actions && <div className="skill-actions">{actions(s)}</div>}
        </div>
      ))}
    </div>
  )
}

function Skills() {
  const { state, run, project: current, home, message } = useContext(Context)
  const project = home ? null : current
  const [opened, open] = useState(null)
  const drafts = React.useRef(new Map())
  const browse = (s) => {
    if (!drafts.current.has(s.id)) drafts.current.set(s.id, new Map())
    open(s)
  }
  const [chosen, pick] = useState([])
  const [query, search] = useState('')
  const [scope, narrow] = useState('all')
  const [source, filterSource] = useState('')
  const [managing, manage] = useState(false)
  const [scanned, mark] = useState(false)
  const [skill, set] = useState(null),
    [found, scan] = useState([])
  const filter = (x) =>
    (!x.pid || x.pid === project?.id) &&
    (!source || skillSource(x) === source) &&
    (scope === 'all' || (scope === 'project' ? x.pid === project?.id : !x.pid)) &&
    [x.name, x.source].join(' ').toLowerCase().includes(query.toLowerCase())
  const matches = found.filter(filter)
  const change = (k, v) => set({ ...skill, [k]: v })
  if (skill)
    return (
      <>
        <Field label={tr('技能名称')}>
          <Input
            disabled={skill.managed || skill.external}
            value={skill.name}
            onChange={(e) => change('name', e.target.value)}
          />
        </Field>
        <Field label={tr('可用范围')}>
          <Select
            options={[
              { value: '', label: tr('全部项目') },
              ...(project ? [{ value: project.id, label: project.name }] : []),
            ]}
            disabled={skill.managed || skill.external}
            value={skill.pid}
            onChange={(v) => change('pid', v)}
          />
        </Field>
        <Field label={tr('分配给')}>
          <Checkbox.Group options={options} value={skill.roles} onChange={(v) => change('roles', v)} />
        </Field>
        {skill.external ? (
          <Field label={tr('指令内容')}>
            <p className="skill-path">{skill.source}</p>
            <Button onClick={() => browse(skill)}>{tr('查看源文件')}</Button>
            {opened && <SkillFiles readOnly initial={opened} drafts={drafts.current.get(opened.id)} close={() => open(null)} />}
          </Field>
        ) : <Field label={tr('指令内容')} hint={tr('导入的是当前文本快照。启用前请先检查来源和指令。')}>
          <Input.TextArea
            readOnly={skill.managed || skill.external}
            rows={14}
            value={skill.body}
            onChange={(e) => change('body', e.target.value)}
          />
        </Field>}
        <Space>
          <Switch checked={skill.enabled} onChange={(v) => change('enabled', v)} />
          {tr('启用')} <Button onClick={() => set(null)}>{tr('取消')}</Button>
          <Button
            type="primary"
            onClick={async () => {
              if (await run('skill', skill, tr('技能已保存'))) {
                set(null)
                scan([])
              }
            }}
          >
            {tr('保存技能')}
          </Button>
        </Space>
      </>
    )
  const actions = (x) => (
    <Space wrap size="small">
      <Switch
        size="small"
        aria-label={tr('默认启用')}
        checked={x.enabled}
        onChange={(enabled) => run('skill', { ...x, enabled })}
      />
      <span className="muted">
        {tr('默认启用')} · {x.roles?.map((r) => roles[r]).join('、') || '—'}
      </span>
      <Button size="small" aria-label={tr('编辑')} icon={<EditOutlined />} onClick={() => set(x)} />
      {(!x.external || x.pid) && (
        <Popconfirm
          title={tr('移除此技能？')}
          description={
            <>
              <p>{tr('删除后，所有引用此技能的项目将失去该来源。')}</p>
              {project && (
                <p>
                  {tr('本项目')} ·{' '}
                  {['plan', 'lead', 'build']
                    .flatMap((r, i) =>
                      projectSkill(project, x, r) ? [['Main', 'TaskLead', 'Worker'][i]] : [],
                    )
                    .join('、') || '—'}
                </p>
              )}
            </>
          }
          onConfirm={() => run('removeSkill', { id: x.id, revision: x.revision })}
        >
          <Button size="small" aria-label={tr('删除')} icon={<DeleteOutlined />} />
        </Popconfirm>
      )}
    </Space>
  )
  async function discover() {
    mark(true)
    pick([])
    const local = project ? await run('scan', { pid: project.id }) : []
    scan((local || []).filter((x) => !state.skills.some((s) => s.source === x.source)))
  }
  return (
    <>
      {managing && <GlobalSources close={() => manage(false)} />}
      {opened && (
        <SkillFiles
          readOnly={opened.external}
          initial={opened}
          drafts={drafts.current.get(opened.id)}
          close={() => open(null)}
        />
      )}
      <Space wrap>
        <Button onClick={() => manage(true)}>{tr('管理全局加载')}</Button>
        <ImportSkill />
        <Button type="primary" onClick={() => set({ ...emptySkill, pid: project?.id || '' })}>
          {tr('新建技能')}
        </Button>
        {project && <Button onClick={discover}>{tr('扫描当前项目')}</Button>}
      </Space>
      <p>{tr('发现 SKILL.md 文件后，先检查内容，再按角色启用。')}</p>
      <div className="row skill-search">
        <Input
          allowClear
          value={query}
          placeholder={tr('搜索名称或来源路径')}
          onChange={(e) => search(e.target.value)}
        />
        <SourceFilter value={source} change={filterSource} />
        {project && (
          <Select
            style={{ minWidth: 110 }}
            value={scope}
            onChange={narrow}
            options={[
              { value: 'all', label: tr('全部范围') },
              { value: 'global', label: tr('全局') },
              ...(project ? [{ value: 'project', label: tr('本项目') }] : []),
            ]}
          />
        )}
      </div>
      {scanned && (
        <>
          <h3>
            {tr('待加载 ·')} {matches.length}
          </h3>
          <Space wrap>
            <Button
              size="small"
              onClick={() => pick([...new Set([...chosen, ...matches.map((x) => x.source)])])}
            >
              {tr('全选筛选结果')}
            </Button>
            <Button size="small" onClick={() => pick([])}>
              {tr('清空')}
            </Button>
            <Button
              disabled={!chosen.length}
              onClick={async () => {
                const result = await run('loadSkills', {
                  items: found.filter((x) => chosen.includes(x.source)),
                })
                if (result) {
                  message.success(tr('已加载') + ' ' + result.added + ' ' + tr('个技能，默认关闭'))
                  scan(found.filter((x) => !chosen.includes(x.source)))
                  pick([])
                }
              }}
            >
              {tr('加载所选（')}
              {chosen.length}）
            </Button>
          </Space>
          <div style={{ maxHeight: 320, overflowY: 'auto' }}>
            {matches.map((x) => (
              <article key={x.source} style={{ overflowWrap: 'anywhere' }}>
                <Checkbox
                  checked={chosen.includes(x.source)}
                  onChange={(e) =>
                    pick(e.target.checked ? [...chosen, x.source] : chosen.filter((k) => k !== x.source))
                  }
                >
                  {x.name} · {x.pid ? tr('本项目') : tr('全局')}
                </Checkbox>
                <details>
                  <summary>{x.source}</summary>
                  <pre style={{ whiteSpace: 'pre-wrap' }}>{x.body}</pre>
                </details>
                <Button size="small" onClick={() => set(x)}>
                  {tr('检查并导入')}
                </Button>
              </article>
            ))}
          </div>
        </>
      )}
      <h3>{tr('已加载')}</h3>
      {project ? (
        <SkillMatrix items={state.skills.filter(filter)} actions={actions} browse={browse} />
      ) : (
        state.skills.filter(filter).map((x) => (
          <article key={x.id}>
            <button className="skill-title" onClick={() => browse(x)}>
              {x.name}
            </button>
            <p className="skill-path">{x.source || x.id}</p>
            {actions(x)}
          </article>
        ))
      )}
      {!state.skills.some(filter) && !matches.length && <Empty description={tr('暂未添加技能')} />}
    </>
  )
}
import { Recycle, Usage } from './resources'
const globalPages = ['模型与角色', '技能库', '通知', '语言', '服务日志', '长期记忆', '关于 ADoing']
const localPages = ['模型用量', 'Agent', '回收站', '任务执行记录']

function RoleInstructions({ role, title }) {
  const { project, run } = useContext(Context)
  const [draft, set] = useState(null)
  const [busy, wait] = useState(false)
  const saved = project.instructions?.[role] ?? ''
  const revision = project.instructionVersions?.[role] ?? null
  async function save() {
    wait(true)
    try {
      if (await run('instruction', { pid: project.id, role, ...draft }, tr('角色指令已保存'))) set(null)
    } finally {
      wait(false)
    }
  }
  return (
    <div data-instruction={role}>
      <b>{title}</b>
      <Input.TextArea
        rows={4}
        disabled={busy}
        aria-label={title}
        value={draft?.body ?? saved}
        onChange={(event) => {
          const body = event.target.value
          set(body === saved ? null : { body, revision: draft ? draft.revision : revision })
        }}
      />
      <Button
        size="small"
        type={draft ? 'primary' : 'default'}
        disabled={!draft}
        loading={busy}
        onClick={save}
      >
        {tr('保存指令')}
      </Button>
    </div>
  )
}

function AgentSkills() {
  const { state, project, run } = useContext(Context)
  const [opened, open] = useState(null)
  const [query, search] = useState('')
  const items = state.skills.filter((s) => !s.pid || s.pid === project.id)
  const missing = Object.entries(skillFields).flatMap(([role, attr]) =>
    Object.entries(project[attr] || {})
      .filter(([, id]) => id && !items.some((s) => s.id === id))
      .map(([name, skill]) => ({ role, name, skill })),
  )
  if (!items.length && !missing.length) return null
  const visible = items.filter((s) =>
    [s.name, s.source].join(' ').toLowerCase().includes(query.toLowerCase()),
  )
  return (
    <>
      <Input
        value={query}
        allowClear
        placeholder={tr('搜索名称或来源路径')}
        onChange={(e) => search(e.target.value)}
      />
      {missing.map(({ role, name, skill }) => (
        <div key={role + skill} className="skill-path">
          {roles[role]} · {name} · {tr('不可用')}{' '}
          <Button
            size="small"
            onClick={() =>
              run('roleSkill', {
                pid: project.id,
                role,
                name,
                skill,
                previous: skill,
                active: false,
              })
            }
          >
            {tr('解除引用')}
          </Button>
        </div>
      ))}
      <SkillMatrix items={visible} browse={open} />
      {!visible.length && <Empty />}
      {opened && <SkillFiles readOnly initial={opened} drafts={new Map()} close={() => open(null)} />}
    </>
  )
}

function Instructions({ legacy = false }) {
  const { state, project, run, openPanel, home } = useContext(Context)
  const [row, set] = useState(project || {})
  const [memory, remember] = useState(state.memory)
  const input = (key, label, rows) => (
    <Field label={label}>
      <Input.TextArea rows={rows} value={row[key]} onChange={(e) => set({ ...row, [key]: e.target.value })} />
    </Field>
  )

  async function save() {
    if (legacy && !(await run('memory', { memory }))) return
    if (!home && project && !(await run('project', { ...row, instructions: undefined, pid: project.id })))
      return
    openPanel('')
  }
  if (legacy)
    return (
      <>
        <Alert
          showIcon
          type="info"
          title={tr('只保存你确认的长期信息，所有角色都会收到对应的上下文。请勿保存密码或密钥。')}
        />
        <Field label={tr('全局记忆')}>
          <Input.TextArea rows={7} value={memory} onChange={(e) => remember(e.target.value)} />
        </Field>
        {!home && project && input('memory', project.name + ' ' + tr('· 项目记忆'), 8)}
        <Button type="primary" onClick={save}>
          {tr('保存')}
        </Button>
      </>
    )
  return (
    <>
      <h3>{project.name}</h3>
      <p>{project.root}</p>
      <AgentSkills />
      <h4>{tr('角色补充指令')}</h4>
      <div className="instruction-columns">
        <RoleInstructions role="plan" title="Main" />
        <RoleInstructions role="lead" title="TaskLead" />
        <RoleInstructions role="build" title="Worker" />
      </div>
      <details>
        <summary>{roles.review}</summary>
        <RoleInstructions role="review" title={roles.review} />
      </details>
      <p>
        TaskLead · <Thinking role="lead" />
      </p>
      <p className="muted">{tr('兼容性以连接为准。若模型拒绝该参数，请改回连接默认。')}</p>
      <Space wrap>
        <Switch checked={!!row.tools} onChange={(tools) => set({ ...row, tools })} />
        {tr('允许模型按需查询仓库')}
      </Space>
      <p>{tr('开启并保存后，模型可检索跟踪文件、查看 Git 状态和历史。查询结果会发给配置的模型。')}</p>

      {input('notes', tr('项目约定'), 6)}
      {input('command', tr('默认验收命令'), 2)}
      {input('previewCmd', tr('默认预览命令（可用 {port}）'), 2)}

      <Space wrap>
        <Button type="primary" onClick={save}>
          {tr('保存')}
        </Button>
        <Popconfirm
          title={tr('从列表移除此项目？仓库、工作区、任务和设置都会保留。')}
          disabled={!project.stopped}
          onConfirm={async () => {
            if (await run('removeProject', { pid: project.id })) openPanel('')
          }}
        >
          <Button
            danger
            disabled={!project.stopped}
            title={project.stopped ? '' : tr('运行中的项目须先停止，再从列表移除')}
          >
            {tr('从列表移除')}
          </Button>
        </Popconfirm>
      </Space>
    </>
  )
}
function Category({ page }) {
  const { enabled, preparing, toggleAlerts, project } = useContext(Context)
  switch (page) {
    case '模型用量':
      return <Usage />
    case 'Agent':
      return <Instructions />
    case '回收站':
      return <Recycle />
    case '任务执行记录':
      return (
        <>
          <Diagnostics pid={project.id} />
          <RecordExport inline />
        </>
      )
    case '模型与角色':
      return <Models />
    case '技能库':
      return <Skills />
    case '长期记忆':
      return <Instructions legacy />
    case '通知':
      return (
        <Space>
          <Switch checked={enabled} loading={preparing} onChange={toggleAlerts} />
          {tr('任务提醒')}
        </Space>
      )
    case '语言':
      return <Language />
    case '服务日志':
      return <ServiceLogs inline />
    case '关于 ADoing':
      return <About inline logo={logo} />
    default:
      return null
  }
}

export function Thinking({ role }) {
  const { state, project, run } = useContext(Context)
  const [pending, wait] = useState(false)
  const previous = project[role + 'Thinking']
  const profile = state.profiles.find(
    (p) => p.id === (role === 'main' ? state.roles.plan : state.roles.lead || state.roles.build),
  )
  const available = profile && profile.kind !== 'codex'
  const options = ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((value, i) => ({
    value,
    label: tr(['连接默认', '关闭', '极简', '低', '中', '高', '更高', '最高'][i]),
  }))
  return (
    <label className="effort">
      {tr('思考强度')}
      <Select
        aria-label={tr('思考强度')}
        size="small"
        style={{ width: 125 }}
        value={available ? previous || 'auto' : tr('连接未指定')}
        options={options}
        disabled={pending || !available}
        onChange={async (level) => {
          wait(true)
          try {
            await run(
              'thinking',
              { role, level, pid: project.id, previous: previous ?? null },
              tr('下一轮生效'),
            )
          } finally {
            wait(false)
          }
        }}
      />
    </label>
  )
}

export function Panel({ name }) {
  const trigger = React.useRef(document.activeElement)
  const { home, openPanel } = useContext(Context)
  const [visible, show] = useState(true)
  const [scope, choose] = useState(!home && name === '项目设置' ? 'project' : 'global')
  const [selected, select] = useState({
    project: localPages[0],
    global: globalPages.includes(name) ? name : globalPages[0],
  })
  const page = selected[scope]
  const pages = scope === 'project' ? localPages : globalPages
  const [seen, visit] = useState([page])
  const refs = React.useRef({})
  const switchTo = (key, group = scope, focus = false) => {
    choose(group)
    select((prev) => ({ ...prev, [group]: key }))
    visit((prev) => (prev.includes(key) ? prev : [...prev, key]))
    if (focus) {
      refs.current[key]?.focus({ preventScroll: true })
      refs.current[key]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }
  function navigate(e, index) {
    // Esc on the navigation itself has no child overlay to dismiss.
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      show(false)
      return
    }
    const to = {
      Home: 0,
      End: pages.length - 1,
      ArrowUp: index - 1,
      ArrowLeft: index - 1,
      ArrowDown: index + 1,
      ArrowRight: index + 1,
    }[e.key]
    if (to === undefined) return
    e.preventDefault()
    switchTo(pages[(to + pages.length) % pages.length], scope, true)
  }
  return (
    <Modal
      className="preferences"
      centered
      width={920}
      open={visible}
      onCancel={() => show(false)}
      afterClose={() => {
        openPanel('')
        const button = trigger.current
        requestAnimationFrame(() => {
          if (
            button?.isConnected &&
            (!document.activeElement ||
              document.activeElement === document.body ||
              document.activeElement.closest('.preferences'))
          )
            button.focus({ preventScroll: true })
        })
      }}
      footer={null}
      title={
        home ? (
          tr('全局设置')
        ) : (
          <div className="pref-scope">
            {['project', 'global'].map((group) => (
              <button
                type="button"
                key={group}
                data-scope={group}
                aria-pressed={scope === group}
                onClick={() => switchTo(selected[group], group)}
              >
                {tr(group === 'project' ? '项目设置' : '全局设置')}
              </button>
            ))}
          </div>
        )
      }
    >
      <div className="pref-body">
        <div className="pref-nav" role="tablist" aria-label={tr('设置分类')}>
          {pages.map((key, i) => (
            <button
              type="button"
              key={key}
              ref={(node) => {
                refs.current[key] = node
              }}
              data-category={key}
              role="tab"
              aria-selected={page === key}
              tabIndex={page === key ? 0 : -1}
              onKeyDown={(e) => navigate(e, i)}
              onClick={() => switchTo(key)}
            >
              {tr(key)}
            </button>
          ))}
        </div>
        {seen.map((key) => (
          <section
            className="pref-content"
            key={key}
            hidden={page !== key}
            role="tabpanel"
            aria-label={tr(key)}
          >
            <Category page={key} />
          </section>
        ))}
      </div>
    </Modal>
  )
}
