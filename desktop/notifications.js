// Native workspace notification lifecycle.
export function alertsFor(post, modal, language, activate = () => {}) {
  const live = new Map()
  let disposed = false
  const status = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission)
  async function receive(data) {
    const { token, type } = data
    if (typeof token !== 'string' || token.length > 100) return
    if (type === 'adoing-permission') {
      let value = status()
      if (data.request && value === 'default') {
        const en = language()
        const accepted = await modal.confirm({
          title: en ? 'Allow task notifications?' : '允许任务提醒？',
          content: en
            ? 'System notifications can show a project name and message summary.'
            : '系统通知可能显示项目名称和消息摘要。',
          okText: en ? 'Allow' : '允许',
          cancelText: en ? 'Cancel' : '取消',
        })
        if (disposed) return
        if (accepted) {
          try {
            value = await Notification.requestPermission()
          } catch {
            value = 'unavailable'
          }
        }
      }
      if (!disposed) post({ type, token, value })
    } else if (type === 'adoing-alert') {
      try {
        if (status() !== 'granted' || live.has(token)) throw new Error()
        const note = new Notification(String(data.title).slice(0, 150), {
          body: String(data.body).slice(0, 300),
          tag: String(data.tag).slice(0, 150),
          silent: true,
        })
        live.set(token, note)
        note.onclick = () => {
          if (!disposed) {
            activate()
            window.focus()
            post({ type: 'adoing-click', token })
          }
        }
        note.onclose = () => {
          live.delete(token)
          if (!disposed) post({ type: 'adoing-alert-end', token })
        }
        note.onerror = () => {
          live.delete(token)
          if (!disposed) post({ type: 'adoing-alert-error', token })
        }
      } catch {
        post({ type: 'adoing-alert-error', token })
      }
    } else if (type === 'adoing-close') {
      live.get(token)?.close()
      live.delete(token)
    }
  }
  return {
    receive,
    dispose() {
      disposed = true
      for (const note of live.values()) note.close()
      live.clear()
    },
  }
}

// Only actionable changes and verified results can notify. Reopening a project is silent.
export function notice(t) {
  if (!t || t.deleted || t.archived || t.busy) return null
  if (t.question || t.paused)
    return {
      key: 'question/' + (t.question || 'paused/' + (t.job?.run || t.submission || '')),
      type: 'attention',
      title: '等待你的确认',
    }
  if (t.delivery === 'recheckFailed') {
    const failure = t.deliveries
      ?.findLast((row) => row.id === t.submission)
      ?.checks?.findLast((c) => c.kind === 'recheck')
    return { key: 'failed/' + (failure?.id || t.submission), type: 'attention', title: '合并后复测失败' }
  }
  if (t.problem) return { key: 'error/' + t.updated, type: 'attention', title: '执行遇到问题' }
  if (t.main) {
    if (t.proposal || t.scope)
      return {
        key: 'proposal/' + (t.proposal || t.scope),
        message: t.scope || t.proposals?.find((p) => p.id === t.proposal)?.scope,
        type: 'attention',
        title: t.proposal ? '待确认提案' : '待确认范围',
      }
    return null
  }
  if (!t.submission || !t.sha) return null
  const key = t.submission
  if (t.stage === 'review') return { key: 'review/' + key, type: 'attention', title: '待验收' }
  if (t.stage === 'done' && t.integratedPass === t.sha)
    return { key: 'pass/' + key, type: 'completion', title: '合并后复测通过' }
  if (t.stage === 'done' && (t.command || t.browserRequired))
    return { key: 'pending/' + key, type: 'attention', title: '目标分支待复测' }
  return null
}

export function notificationSound() {
  let audio
  return {
    async play() {
      try {
        audio ??= new AudioContext()
        if (audio.state !== 'running') await audio.resume()
        if (!audio || audio.state !== 'running') return false
        const beep = audio.createOscillator(),
          volume = audio.createGain(),
          now = audio.currentTime
        beep.frequency.value = 720
        volume.gain.setValueAtTime(0, now)
        volume.gain.linearRampToValueAtTime(0.05, now + 0.008)
        volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.19)
        beep.connect(volume).connect(audio.destination)
        beep.start(now)
        beep.stop(now + 0.2)
        return true
      } catch {
        return false
      }
    },
    dispose() {
      audio?.close().catch(() => {})
      audio = null
    },
  }
}

// What a system notification opens: the task and, for delivery messages, the exact submission
// it was raised for, captured when it was shown, never the task's latest version.
export function target(t, info) {
  const versioned = /^(review|pass|failed|pending)\//.test(info.key)
  return {
    id: t.id,
    pid: t.pid,
    main: !!t.main,
    ...(info.message ? { message: info.message } : {}),
    submission: versioned && t.submission ? t.submission : null,
  }
}

// Main delivery cards and the inbox share the same persisted check/submission IDs.
// They have no independent notification lifecycle.
export function deliveryCards(tasks, main) {
  const cards = []
  for (const task of tasks) {
    if (task.origin !== main.id || task.pid !== main.pid || task.deleted) continue
    for (const d of task.deliveries || []) {
      for (const c of d.checks || []) {
        if (c.kind !== 'submit' && c.kind !== 'recheck') continue
        const review = c.kind === 'submit'
        if (review && !c.ok) continue
        cards.push({
          id: review ? 'review/' + d.id : (c.ok ? 'pass/' : 'failed/') + c.id,
          purpose: !review && c.ok ? 'completion' : 'attention',
          at: c.at,
          by: 'Main',
          label: review ? '待验收' : c.ok ? '合并后复测通过' : '合并后复测失败',
          body: task.title,
          target: task.id,
          submission: d.id,
          sha: d.sha,
        })
      }
    }
  }
  return cards.sort((a, b) => a.at - b.at)
}
export function mainAlerts(t) {
  if (!t.main || t.deleted || t.archived) return []
  return (t.chat || [])
    .filter((m) => m.by === 'Main' && m.purpose === 'attention' && m.id)
    .map((m) => ({
      key: 'attention/' + m.id,
      type: 'attention',
      title: '需关注',
      message: m.id,
      detail: m.body,
      at: m.at,
    }))
}
