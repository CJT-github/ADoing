import { mainAlerts } from './notifications.js'
// Local read state never approves a submission or changes handling status.
const hash = (text) => {
  let h = 0
  for (const c of String(text)) h = (h * 31 + c.codePointAt(0)) >>> 0
  return h.toString(36)
}

export function inbox(tasks, pid, read = []) {
  const seen = new Set(read)
  const rows = []
  const push = (t, row) => rows.push({ task: t.id, title: t.title, ...row })
  for (const t of tasks) {
    if (t.pid !== pid || t.deleted || t.archived) continue
    if (t.question)
      push(t, {
        key: 'question/' + t.id + '/' + hash(t.question),
        kind: 'attention',
        label: '等待你的确认',
        detail: t.question,
        at: t.updated,
        actionable: !t.busy,
      })
    if (t.main) {
      for (const a of mainAlerts(t)) push(t, { ...a, kind: a.type, label: a.title, actionable: true })
      if (t.proposal || t.scope)
        push(t, {
          key: 'proposal/' + (t.proposal || t.scope),
          message: t.scope || t.proposals?.find((p) => p.id === t.proposal)?.scope,
          kind: 'attention',
          label: t.proposal ? '待确认提案' : '待确认范围',
          at: t.updated,
          actionable: !t.busy,
        })
      continue
    }
    if (t.problem && !t.busy && t.delivery !== 'recheckFailed')
      push(t, {
        key: 'error/' + t.id + '/' + hash(t.problem),
        kind: 'attention',
        label: '执行遇到问题',
        detail: t.problem.slice(0, 300),
        at: t.updated,
        actionable: true,
      })
    for (const d of t.deliveries || []) {
      const live = d.id === t.submission && d.sha === t.sha
      const approved = d.checks.some((c) => ['merge', 'integrate'].includes(c.kind) && c.ok)
      const sent = d.checks.find((c) => c.kind === 'submit')
      push(t, {
        key: 'review/' + d.id,
        kind: 'attention',
        label: '待验收',
        submission: d.id,
        sha: d.sha,
        at: sent?.at || d.at,
        actionable: live && t.stage === 'review' && !t.busy,
        handled: !(live && t.stage === 'review'),
        approved,
      })
      const rechecks = d.checks.filter((c) => c.kind === 'recheck')
      for (const c of rechecks)
        push(t, {
          key: (c.ok ? 'pass/' : 'failed/') + c.id,
          kind: c.ok ? 'completion' : 'attention',
          label: c.ok ? '合并后复测通过' : '合并后复测失败',
          submission: d.id,
          sha: d.sha,
          at: c.at,
          actionable: !c.ok && live && t.delivery === 'recheckFailed' && c === rechecks.at(-1),
          handled: !c.ok && !(live && t.delivery === 'recheckFailed' && c === rechecks.at(-1)),
        })
    }
  }
  for (const row of rows) row.unread = row.actionable && !seen.has(row.key)
  rows.sort((a, b) => b.actionable - a.actionable || b.at - a.at)
  return rows
}

// Read marks stay in this browser and access address (localStorage is per origin), per project.
const readKey = (pid) => 'adoing.read.' + pid
export function loadRead(pid, storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage.getItem(readKey(pid)) || '[]')
    return { keys: Array.isArray(raw) ? raw.filter((k) => typeof k === 'string') : [], saved: true }
  } catch {
    return { keys: [], saved: false }
  }
}
export function saveRead(pid, keys, storage = globalThis.localStorage) {
  const list = [...new Set(keys)].slice(-4000)
  try {
    storage.setItem(readKey(pid), JSON.stringify(list))
    return { keys: list, saved: true }
  } catch {
    return { keys: list, saved: false }
  }
}
