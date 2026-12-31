import React, { useContext, useEffect, useState } from 'react'
import { AutoComplete, Alert, Button, Checkbox, Empty, Input, Modal, Segmented, Select, Space } from 'antd'
import { skillSource, SourceFilter } from './skill-files'
import { tr } from './language'
import { Context, Field, api } from './shared'

// First-run guide. Shown once per browser and access address while no model connection
// exists; finishing or skipping is remembered, and it never opens while state is unknown.
const KEY = 'adoing.onboarding'
function remembered() {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return 'unreadable'
  }
}
function remember(value) {
  try {
    localStorage.setItem(KEY, value)
    return true
  } catch {
    return false
  }
}
const kinds = [
  { value: 'chat', label: 'OpenAI 兼容 · Chat Completions' },
  { value: 'responses', label: 'Responses API' },
  { value: 'anthropic', label: 'Anthropic Messages' },
]

export function Onboarding({ loaded }) {
  const { state, run, message } = useContext(Context)
  const [open, show] = useState(false)
  const [panel, turn] = useState('skills')
  const [found, list] = useState(null)
  const [chosen, pick] = useState([])
  const [query, search] = useState('')
  const [source, filter] = useState('')
  const [failed, fail] = useState(false)
  const matching = (found || []).filter(
    (s) =>
      (!source || skillSource(s) === source) &&
      [s.name, s.source].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  )
  const [draft, edit] = useState({ kind: 'chat', base: '', key: '', model: '' })
  const [status, report] = useState(null)
  const [options, models] = useState([])
  const revision = React.useRef(0)
  const input = React.useRef(null)
  const [expanded, expand] = useState(false)
  const [busy, wait] = useState('')
  useEffect(() => {
    if (loaded && !state.profiles.length && !remembered()) show(true)
  }, [loaded])
  useEffect(() => {
    if (!open || found) return
    fail(false)
    api('scan')
      .then((rows) => {
        const available = rows.filter((x) => !state.skills.some((s) => s.source === x.source))
        list(available)
        pick((prev) => prev.filter((path) => available.some((s) => s.source === path)))
      })
      .catch(() => {
        fail(true)
        list([])
      })
  }, [open, found])
  const close = (value) => {
    if (!remember(value)) message.warning(tr('此浏览器无法保存该选择，下次打开可能再次显示引导'))
    revision.current++
    show(false)
  }
  const change = (k, v) => {
    revision.current++
    if (busy !== 'save') wait('')
    report(null)
    if (k !== 'model') {
      models([])
      expand(false)
    }
    edit({
      ...draft,
      [k]: v,
      ...(['base', 'model', 'kind'].includes(k) && draft[k] !== v ? { vision: false } : {}),
    })
  }
  async function check(getList = false) {
    const serial = ++revision.current
    wait(getList ? 'models' : 'test')
    report(null)
    if (getList) models([])
    try {
      const value = await api(getList ? 'models' : 'testProfile', { draft })
      if (revision.current !== serial) return
      if (getList) {
        models(value.map((value) => ({ value })))
        report({ ok: true, text: tr('已获取') + ' ' + value.length + ' ' + tr('个模型 ·') })
        input.current?.focus()
        expand(true)
      } else report({ ok: true, text: tr('连接成功') + (value.answer ? ' · ' + value.answer : '') })
    } catch (e) {
      if (revision.current === serial) report({ ok: false, text: String(e.message || e) })
    } finally {
      if (revision.current === serial) wait('')
    }
  }
  async function save() {
    wait('save')
    try {
      const row = await run('profile', { ...draft, name: draft.model || 'Default' })
      if (!row) return
      const all = { plan: row.id, lead: row.id, build: row.id, review: row.id }
      if (await run('roles', { ...all, rolesVersion: state.rolesVersion ?? null }, tr('已保存为默认模型'))) {
        edit({ kind: 'chat', base: '', key: '', model: '' })
        turn('skills')
      }
    } finally {
      wait('')
    }
  }
  return (
    <Modal
      open={open}
      title={tr('开始使用 ADoing')}
      onCancel={() => close('skipped')}
      footer={
        <Button data-onboarding-later="" onClick={() => close('skipped')}>
          {tr('稍后设置')}
        </Button>
      }
      width={620}
      destroyOnHidden
    >
      <Segmented
        data-onboarding-panels=""
        value={panel}
        onChange={turn}
        options={[
          { value: 'skills', label: tr('全局 Skills') },
          { value: 'model', label: tr('连接模型') },
        ]}
      />
      {panel === 'skills' ? (
        <div data-onboarding-skills="">
          <p>{tr('无需项目或模型即可核对并加载本机发现的全局 Skills。加载不调用模型，也不提交模型草稿。')}</p>
          <Button disabled={!found} onClick={() => list(null)}>
            {tr('重新扫描')}
          </Button>
          {failed ? (
            <Alert type="error" title={tr('读取失败')} />
          ) : found === null ? (
            <p className="muted">{tr('正在查找…')}</p>
          ) : found.length === 0 ? (
            <Empty description={tr('未发现新的全局 Skills')} />
          ) : (
            <>
              <Space wrap>
                <Input
                  value={query}
                  allowClear
                  placeholder={tr('搜索名称或来源路径')}
                  onChange={(e) => search(e.target.value)}
                />
                <SourceFilter value={source} change={filter} />
                <Button
                  disabled={!matching.length}
                  onClick={() => pick([...new Set([...chosen, ...matching.map((s) => s.source)])])}
                >
                  {tr('全选筛选结果')}
                </Button>
              </Space>
              <p>
                {tr('匹配')} {matching.length}/{found.length} · {tr('已选')} {chosen.length}
              </p>
              <div className="skill-candidates">
                {!matching.length && <Empty description={tr('没有匹配结果')} />}
                {matching.map((s) => (
                  <div key={s.source} className="skill-path">
                    <Checkbox
                      checked={chosen.includes(s.source)}
                      onChange={(e) =>
                        pick(e.target.checked ? [...chosen, s.source] : chosen.filter((v) => v !== s.source))
                      }
                    >
                      <b>{s.name}</b> · {skillSource(s)}
                    </Checkbox>
                    <details>
                      <summary>{tr('来源与路径')}</summary>
                      {s.source}
                    </details>
                  </div>
                ))}
              </div>
              <div>
                <Button
                  disabled={!chosen.length}
                  onClick={async () => {
                    const r = await run('configureSources', {
                      remove: [],
                      add: found.filter((x) => chosen.includes(x.source)),
                    })
                    if (r) {
                      message.success(tr('已加载') + ' ' + r.added + ' ' + tr('个技能，默认关闭'))
                      list(found.filter((x) => !chosen.includes(x.source)))
                      pick([])
                    }
                  }}
                >
                  {tr('加载所选')}
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div data-onboarding-model="">
          <Field label={tr('服务类型')}>
            <Select value={draft.kind} onChange={(v) => change('kind', v)} options={kinds} />
          </Field>
          <Field label={tr('API 根地址')}>
            <Input
              data-onboarding-base=""
              value={draft.base}
              placeholder={draft.kind === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1'}
              onChange={(e) => change('base', e.target.value)}
            />
          </Field>
          {draft.kind === 'anthropic' && (
            <Checkbox checked={!!draft.anthropicBearer} onChange={(e) => change('anthropicBearer', e.target.checked)}>
              {tr('使用 Bearer 令牌（默认使用 x-api-key）')}
            </Checkbox>
          )}
          <Field label="API Key">
            <Input.Password
              autoComplete="new-password"
              value={draft.key}
              placeholder={tr('普通密钥或 ${OPENAI_API_KEY}')}
              onChange={(e) => change('key', e.target.value)}
            />
          </Field>
          <Field label={tr('模型 ID')}>
            <div className="row">
              <AutoComplete
                style={{ flex: 1, minWidth: 0 }}
                ref={input}
                value={draft.model}
                options={options}
                showSearch={{ filterOption: (q, item) => item.value.toLowerCase().includes(q.toLowerCase()) }}
                open={expanded && options.length > 0}
                onOpenChange={expand}
                onChange={(v) => change('model', v)}
                onSelect={() => expand(false)}
                defaultActiveFirstOption={false}
              >
                <Input data-onboarding-model-id="" />
              </AutoComplete>
              <Button
                data-onboarding-models=""
                disabled={!!busy || !draft.base.trim()}
                loading={busy === 'models'}
                onClick={() => check(true)}
              >
                {tr('获取模型列表')}
              </Button>
            </div>
          </Field>
          <Checkbox checked={!!draft.vision} onChange={(e) => change('vision', e.target.checked)}>
            {tr('此模型支持视觉输入，允许发送图片')}
          </Checkbox>
          {status && <Alert type={status.ok ? 'success' : 'error'} showIcon title={status.text} />}
          <Space>
            <Button
              loading={busy === 'test'}
              disabled={!!busy || !draft.base.trim() || !draft.model.trim()}
              onClick={() => check()}
            >
              {tr('测试连接')}
            </Button>
            <Button
              type="primary"
              data-onboarding-save=""
              loading={busy === 'save'}
              disabled={!!busy || !draft.base.trim() || !draft.model.trim()}
              onClick={save}
            >
              {tr('保存为默认模型')}
            </Button>
          </Space>
        </div>
      )}
    </Modal>
  )
}
