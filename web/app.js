const $ = (s) => document.querySelector(s)
const dialog = $('dialog')
const esc = (x) =>
  String(x ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const date = (x) =>
  new Date(x).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
const stages = { draft: '待规划', work: '开发中', review: '待验收', done: '已合并' }
const labels = { plan: '规划中', build: '开发中', review: '审查中', check: '测试中', chat: '回复中' }
const button = (act, label, cls = '', id = '') =>
  `<button type="button" class="${cls}" data-act="${act}" data-id="${id}">${label}</button>`
const input = (k, label, value = '', hint = '', required = false) =>
  `<label>${label}<input name="${k}" value="${esc(value)}" placeholder="${hint}" ${required ? 'required' : ''}></label>`
const area = (k, label, value = '', hint = '', rows = 5) =>
  `<label>${label}<textarea rows="${rows}" placeholder="${hint}" name="${k}">${esc(value)}</textarea></label>`
const line = (...items) => `<div class="line">${items.join('')}</div>`
let state,
  pid = localStorage.project,
  screen = 'home',
  selected = '',
  tab = '',
  timer,
  loading = false
const project = () => state.projects.find((p) => p.id === pid)
const task = () => state.tasks.find((t) => t.id === selected)
const drafts = new Map()
function remember() {
  if (!selected || !dialog.open || !['task', 'talk'].includes(tab)) return
  const fields = [...dialog.querySelectorAll('input,textarea')]
  if (fields.length)
    drafts.set(
      selected + tab,
      fields.map((f) => [f.name, f.type === 'checkbox' ? f.checked : f.value]),
    )
}
function toast(msg) {
  const node = $('output')
  node.textContent = msg
  node.hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => (node.hidden = true), 5500)
}
async function request(op, data = {}) {
  const res = await fetch(
    op ? '/action' : '/state',
    op
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...data, op }),
        }
      : {},
  )
  const payload = await res.json()
  if (!res.ok) throw new Error(payload.error)
  return payload
}
const events = (items) =>
  items.length
    ? items
        .map(
          (e) =>
            `<article><small>${date(e.at)}　${esc(e.title)}</small><pre>${esc(e.text)}</pre></article>`,
        )
        .join('')
    : '<p>还没有活动记录。</p>'
function render() {
  const p = project()
  $('#projects').innerHTML =
    state.projects
      .map((x) => button('project', '⑂　' + esc(x.name), x.id === pid ? 'current' : '', x.id))
      .join('') || '<small>尚未连接仓库</small>'
  for (const name of ['home', 'feed']) $('#' + name).classList.toggle('active', screen === name)
  $('#crumb').innerHTML = '工作空间　 /　 <strong>' + esc(p?.name || '快速开始') + '</strong>'
  if (!p) {
    $('#canvas').innerHTML = `<div class="intro">
    <div class="art"><svg viewBox="0 0 400 134" width="400" aria-hidden="true">
      <path d="M0 88H400" stroke="#adadad" stroke-dasharray="4 6"/>
      <path d="M52 88H349 M95 88C140 88 129 33 176 33H223C271 33 258 88 305 88" fill="none" stroke="#141414" stroke-width="3"/>
      <g stroke-width="3" stroke="#141414" fill="#ffffff"><circle cx="52" cy="88" r="9"/><circle cx="95" cy="88" r="9"/><circle cx="176" cy="33" r="10"/><circle cx="223" cy="33" r="10"/></g>
      <rect x="283" y="66" width="44" height="44" rx="13" fill="#ffffff" stroke="#141414" stroke-width="3"/>
      <path d="m294 88 8 8 14-16" fill="none" stroke="#141414" stroke-width="3.5"/></svg></div>
    <small>ADOING　 /　 LOCAL WORKSPACE</small>
    <h1>从一个 Git 仓库开始</h1><p>在独立分支里安排开发任务，查看代码变更，验收后再合并。</p>
    ${button('add', '＋　连接本地项目', 'primary')}
    <div class="guide"><div><b>01　确认方案</b><p>写下需求，自行规划或请 AI 拆解。</p></div><div><b>02　独立开发</b><p>每项任务都有自己的 Git 工作区。</p></div><div><b>03　验收合并</b><p>核对差异和测试结果，决定是否合并。</p></div></div></div>`
    return
  }
  const tasks = state.tasks.filter((t) => t.pid === pid)
  const board = Object.entries(stages)
    .map(([k, v]) => {
      const group = tasks.filter((t) => t.stage === k)
      return `<section class="lane ${k}"><h3><i></i>${v} <small>${group.length}</small></h3>${
        group
          .map((t) =>
            button(
              'task',
              `<small>AD-${t.id.slice(0, 5)}　${date(t.updated)}</small><b>${esc(t.title)}</b><span>${esc(t.goal)}</span><small>${t.busy ? labels[t.busy] : t.problem ? '需处理' : '⑂ ' + esc(t.branch)}　·　${t.tokens.toLocaleString()} tokens</small>`,
              'card',
              t.id,
            ),
          )
          .join('') || '<div class="empty">暂无任务</div>'
      }${k === 'draft' ? button('new', '＋　新建任务', 'ghost') : ''}</section>`
    })
    .join('')
  $('#canvas').innerHTML =
    `<div class="heading"><div><h1>${screen === 'home' ? '任务看板' : '活动记录'}</h1><small>${esc(p.root)}</small></div>${line(button('notes', '项目说明'), button('new', '＋ 新建任务', 'primary'))}</div>
  <p>${tasks.length} 项任务　 /　 ${tasks.filter((t) => t.busy).length} 项执行中　 /　 ${tasks.reduce((n, t) => n + t.tokens, 0).toLocaleString()} tokens</p>
  ${screen === 'home' ? '<div class="board">' + board + '</div>' : events(tasks.flatMap((t) => t.events.map((e) => ({ ...e, title: t.title }))).sort((a, b) => b.at - a.at))}`
}
function modal(title, content, op = '', label = '保存', wide = false) {
  dialog.className = wide ? 'wide' : ''
  dialog.innerHTML = `<form><div class="heading"><h2>${esc(title)}</h2>${button('close', '×', 'close')}</div>${content}${op ? line(button('close', '取消'), `<button class="primary" type="submit" data-send="${op}">${label}</button>`) : ''}</form>`
  if (!dialog.open) dialog.showModal()
}
function detail(t, which = 'task') {
  selected = t.id
  tab = which
  const controls = [
    ['task', '概览'],
    ['talk', '讨论'],
    ['history', '运行记录'],
  ]
  if (t.path) controls.push(['diff', '代码差异'])
  let html = line(
    ...controls.map(([key, name]) => button(key, name, tab === key ? 'active' : '', t.id)),
    button('export', '导出'),
  )
  html += `<p>${stages[t.stage]}　·　⑂ ${esc(t.branch)}　·　${t.tokens.toLocaleString()} tokens</p>`
  if (t.problem) html += '<pre class="error">' + esc(t.problem) + '</pre>'
  if (t.busy) html += line('<strong>' + labels[t.busy] + ' …</strong>', button('stop', '停止'))
  if (tab === 'history') html += events([...t.events].reverse())
  if (tab === 'talk') {
    html +=
      t.chat.map((m) => `<article><small>${m.by}</small><pre>${esc(m.body)}</pre></article>`).join('') ||
      '<p>可以先与规划模型讨论实现细节，后续规划会参考最近的对话。</p>'
    if (!t.busy)
      html +=
        area('body', '本轮问题', '', '向 Codex 提问', 3) + line(button('chat', '发送给顾问', 'primary'))
  }
  if (tab === 'diff') html += '<pre class="patch">正在读取…</pre>'
  if (tab === 'task') {
    html += '<h3>需求</h3><pre>' + esc(t.goal) + '</pre>'
    if (t.path) html += `<p>工作区 ${button('copy', '复制路径', 'mini')}</p><code>${esc(t.path)}</code>`
    const cmd = input('command', '验收命令（可选，手动点击后执行）', t.command, '例如 npm test')
    if (t.stage === 'draft' && !t.busy) {
      html +=
        area(
          'plan',
          '实施方案',
          t.plan,
          '可手动填写，也可让 Codex 生成。以 - [ ] 开头的行会成为验收清单。',
          8,
        ) +
        cmd +
        line(
          button('plan', 'AI 生成方案'),
          button('save', '保存草稿'),
          button('refreshBase', '更新基准版本'),
          button('approve', '确认方案并创建工作区', 'primary'),
        )
    } else {
      html +=
        '<details><summary>实施方案</summary><pre>' + esc(t.plan || '尚未确认') + '</pre></details>'
    }
    if (t.steps?.length) {
      html += '<h3>验收清单　' + t.steps.filter((s) => s.done).length + ' / ' + t.steps.length + '</h3>'
      html += t.steps
        .map((s, i) => {
          const label = (s.done ? '☑　' : '☐　') + esc(s.label)
          return t.busy || t.stage === 'done'
            ? '<pre>' + label + '</pre>'
            : button('step', label, 'step', i)
        })
        .join('')
    }
    if (t.stage === 'work' && !t.busy) {
      html += '<p>可直接在工作区编辑文件，也可交给 Codex。提交审查会记录工作区内所有未忽略的改动。</p>'
      html +=
        area('body', '补充开发要求', '', '可选', 2) +
        cmd +
        '<label class="team"><input type="checkbox" name="team" ' +
        (t.team ? 'checked' : '') +
        '> 允许 Codex 分派子任务（可能增加模型用量）</label>' +
        line(button('build', '启动 AI 开发'), button('submit', '提交审查', 'primary'))
    }
    if (t.sha) html += '<code>版本　' + esc(t.sha) + '</code>'
    if (t.stage === 'review' && !t.busy) {
      if (t.command)
        html += '<pre>' + esc(t.command) + (t.passed === t.sha ? '　✓ 已通过' : '　待通过') + '</pre>'
      if (t.review) html += '<pre>' + esc(t.review) + '</pre>'
      html +=
        line(
          t.command ? button('check', '运行测试') : '',
          button('review', 'AI 审查'),
          button('sync', '同步目标分支'),
        ) +
        area('body', '修改意见', '', '退回时填写', 2) +
        line(button('revise', '退回修改'), button('merge', '批准并合并', 'primary'))
    }
    if (t.events.length) html += '<h3>最新动态</h3>' + events(t.events.slice(-1))
  }
  modal(t.title, html, '', '', true)
  for (const [name, value] of drafts.get(t.id + tab) || []) {
    const f = $('form').elements.namedItem(name)
    if (f && f.type === 'checkbox') f.checked = value
    else if (f) f.value = value
  }
  if (tab === 'diff')
    request('diff', { id: t.id })
      .then((r) => {
        if (selected === t.id && $('.patch'))
          $('.patch').textContent = [r.summary, r.patch].filter(Boolean).join('\n') || '暂时没有变更'
      })
      .catch((e) => {
        if ($('.patch')) $('.patch').textContent = e.message
      })
}

async function refresh() {
  state = await request()
  if (!project()) pid = state.projects[0]?.id
  render()
}
dialog.addEventListener('close', () => {
  selected = ''
  tab = ''
})
async function act(key, id) {
  if (loading) return
  const t = task(),
    p = project()
  const values = dialog.open ? Object.fromEntries(new FormData($('form'))) : {}
  switch (key) {
    case 'close':
      remember()
      return dialog.close()
    case 'home':
    case 'feed':
      screen = key
      return render()
    case 'project':
      localStorage.project = pid = id
      screen = 'home'
      return render()
    case 'task':
    case 'talk':
    case 'history':
    case 'diff':
      remember()
      return detail(
        state.tasks.find((x) => x.id === id),
        key,
      )
    case 'add':
      return modal(
        '连接本地项目',
        '<p>选择已完成首次提交的可信 Git 仓库。连接后不会自动执行任务。</p>' +
          input('root', '仓库根目录', '', 'D:\\Projects\\my-app', true),
        'register',
        '连接项目',
      )
    case 'new':
      return modal(
        '新建任务',
        input('title', '任务名称', '', '例如，增加导出功能', true) +
          area('goal', '需求说明', '', '期望行为、范围与验收条件'),
        'create',
        '创建任务',
      )
    case 'models':
      return modal(
        '模型设置',
        '<p>使用本机 Codex CLI 的登录与服务商设置。留空沿用默认模型。运行 AI 时，相关内容将发往所配置的服务。</p>' +
          ['plan', 'build', 'review']
            .map((k, i) =>
              input(k, ['规划与讨论', '代码开发', '独立审查'][i], state.models[k], '默认模型'),
            )
            .join(''),
        'settings',
      )
    case 'notes':
      if (!dialog.open)
        return modal(
          '项目说明',
          area('notes', '附加给各角色的项目约定', p.notes, '代码规范、技术选型、常用命令等', 10),
          'notes',
        )
      break
    case 'step':
      remember()
      values.index = Number(id)
      break
    case 'refreshBase':
      if (!confirm('使用当前仓库的分支和最新提交作为基准？请重新核对方案。')) return
      break
    case 'copy':
      await navigator.clipboard.writeText(t.path)
      return toast('已复制路径')
    case 'export': {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([JSON.stringify(t, null, 2)], { type: 'application/json' }))
      a.download = 'AD-' + t.id + '.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 3000)
      return
    }
    case 'merge':
      if (!confirm('将 ' + t.sha.slice(0, 10) + ' 合并到 ' + t.branch + '？这会更新本地目标分支。'))
        return
      break
    case 'submit':
      if (!confirm('在任务分支提交所有未忽略的更改？请先确认其中没有密钥等敏感文件。')) return
      break
    case 'check':
      if (!confirm('仅在信任代码时运行。将以当前用户权限执行以下命令\n' + t.command)) return
      break
    case 'plan':
      if (values.plan && !confirm('生成后将替换当前方案，是否继续？')) return
      break
  }
  loading = true
  try {
    const result = await request(key, {
      ...values,
      pid,
      id: t?.id,
      sha: t?.sha,
      team: values.team === 'on',
      updated: key === 'stop' ? undefined : t?.updated,
    })
    if (t && key !== 'step') drafts.delete(t.id + tab)
    if (key === 'register') {
      localStorage.project = pid = result.id
      screen = 'home'
    }
    await refresh()
    if (key === 'create') detail(state.tasks.find((x) => x.id === result.id))
    else if (t) detail(task(), tab)
    else dialog.close()
  } finally {
    loading = false
  }
}
function perform(key, id) {
  act(key, id).catch((e) => {
    if (dialog.open) {
      dialog.querySelector('.notice')?.remove()
      const node = document.createElement('pre')
      node.className = 'error notice'
      node.textContent = e.message
      $('form').append(node)
      node.scrollIntoView({ block: 'nearest' })
    } else toast(e.message)
  })
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]')
  if (b) perform(b.dataset.act, b.dataset.id)
})
dialog.addEventListener('cancel', remember)
dialog.addEventListener('submit', (e) => {
  e.preventDefault()
  if (e.submitter) perform(e.submitter.dataset.send)
})
await refresh().catch((e) => toast(e.message))
setInterval(async () => {
  if (loading || !state?.tasks.some((t) => t.busy)) return
  const previous = task()
  try {
    await refresh()
    if (dialog.open && previous?.busy && previous.id === selected && tab !== 'diff') detail(task(), tab)
  } catch (e) {
    toast(e.message)
  }
}, 1800)
