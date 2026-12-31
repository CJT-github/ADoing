import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import * as repo from './repo.js'
import { ensure } from './repo.js'
import { run } from './runner.js'

const uid = () => randomUUID().slice(0, 12)
const field = (x, max = 10000) =>
  String(x ?? '')
    .trim()
    .slice(0, max)
const required = (x, max) => {
  const v = field(x, max)
  ensure(v, '请填写必填项')
  return v
}
const log = (t, text) => {
  t.updated = Date.now()
  t.events.push({ at: t.updated, text: field(text, 24000) })
  if (t.events.length > 250) t.events.shift()
}

const roles = {
  plan: '查看当前项目。输出可直接评审的实施计划，包含目标、文件范围、分步清单与验收标准。每个可核验的步骤以 - [ ] 开头。只读，不实施。',
  build: '在当前任务工作区实施已确认的计划，验证结果并报告改动。不要提交、切换分支或操作其他工作区。',
  review: '独立审查以下提交区间的实际差异。列出缺陷、严重程度和验收缺口。不要修改任何文件。',
  chat: '以项目顾问身份回答本轮问题，结合仓库中的实际情况。只读。',
}
export function studio(dir, runner = run) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'state.json')
  const state = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { projects: [], tasks: [], models: {} }
  const jobs = new Map()
  const save = () => {
    writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
  for (const task of state.tasks)
    if (task.busy) {
      log(task, '服务中断，执行结果待核对')
      task.busy = ''
      task.problem = '上次运行中断，请检查后继续'
    }
  save()

  function start(t, p, role, question = '') {
    ensure(jobs.size < 4, '已有四项工作执行中，请稍后重试')
    const model = state.models[role === 'chat' ? 'plan' : role]
    const team = role === 'build' && t.team === true
    const prompt = [
      roles[role],
      p.notes,
      '任务：' + t.title,
      t.goal,
      t.plan,
      team &&
        '作为开发负责人，按文件范围分工。可将互不依赖的工作交给子代理并行实施，避免重叠写入。你负责协调依赖、等待结果、检查整体改动并汇总各自的工作。',
      t.sha && '版本区间 ' + t.base + '..' + t.sha,
      ...t.chat.slice(-12).map((m) => m.by + '：' + m.body),
      question,
    ]
      .filter(Boolean)
      .join('\n\n')
    const controller = new AbortController()
    jobs.set(t.id, controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1800000)])
    const name = { plan: '规划', build: '开发', review: '审查', chat: '讨论', check: '测试' }[role]
    t.busy = role
    t.problem = ''
    log(t, name + '开始 · ' + (role === 'check' ? t.command : model || 'Codex 默认模型'))
    const report = (msg) => {
      log(t, msg)
      save()
    }
    async function perform() {
      try {
        const result = await runner({
          cwd: t.path || p.root,
          role,
          model,
          prompt,
          signal,
          report,
          command: t.command,
          team,
        })
        signal.throwIfAborted()
        t.tokens += result.tokens || 0
        const text = required(result.text, 32000)
        if (role === 'plan') t.plan = text
        if (role === 'chat') t.chat.push({ by: '顾问', body: text })
        if (role === 'check' || role === 'review') {
          repo.assertReview(t)
          if (role === 'check') t.passed = t.sha
          if (role === 'review') t.review = text
        }
        log(t, name + '完成\n' + text)
      } catch (e) {
        t.problem = field(e.message || e)
        log(t, name + '中断 · ' + t.problem)
      } finally {
        t.busy = ''
        jobs.delete(t.id)
        save()
      }
    }
    void perform()
  }

  function action(op, data = {}) {
    if (op === 'register') {
      const p = repo.inspect(required(data.root, 2000))
      ensure(!state.projects.some((x) => x.root === p.root), '这个仓库已经在列表中')
      const project = { ...p, id: uid(), notes: '' }
      state.projects.push(project)
      save()
      return project
    }
    if (op === 'settings') {
      for (const role of ['plan', 'build', 'review']) state.models[role] = field(data[role], 120)
      save()
      return state.models
    }
    const t = state.tasks.find((x) => x.id === data.id)
    const p = state.projects.find((x) => x.id === (t?.pid || data.pid))
    ensure(p, '请先选择项目')
    if (op === 'notes') {
      p.notes = field(data.notes)
      save()
      return p
    }
    if (op === 'create') {
      const info = repo.inspect(p.root)
      p.branch = info.branch
      const task = {
        id: uid(),
        pid: p.id,
        title: required(data.title, 120),
        goal: required(data.goal),
        stage: 'draft',
        plan: '',
        command: '',
        chat: [],
        events: [],
        tokens: 0,
        busy: '',
        problem: '',
        branch: info.branch,
        source: repo.git(p.root, 'rev-parse', 'HEAD'),
      }
      log(task, '创建需求 · ' + info.branch)
      state.tasks.unshift(task)
      save()
      return task
    }
    ensure(t, '未找到任务')
    if (op === 'diff') {
      if (t.stage === 'done')
        return {
          patch: repo.git(
            p.root,
            'diff',
            '--no-ext-diff',
            '--no-textconv',
            '--stat',
            '-p',
            t.base,
            t.sha,
          ),
        }
      if (t.stage === 'review') repo.assertReview(t)
      return repo.changes(t)
    }
    if (op === 'stop') {
      ensure(jobs.has(t.id), '当前没有执行中的工作')
      jobs.get(t.id).abort(new Error('已手动停止'))
      return t
    }
    ensure(!t.busy, '任务仍在运行')
    if (data.updated !== undefined) ensure(t.updated === data.updated, '任务已更新，请刷新后重试')
    const at = (stage) => ensure(t.stage === stage, '当前阶段不支持此操作')
    switch (op) {
      case 'chat': {
        const body = required(data.body)
        t.chat.push({ by: '我', body })
        start(t, p, 'chat')
        break
      }
      case 'plan':
        at('draft')
        if (data.plan !== undefined) t.plan = field(data.plan, 32000)
        if (data.command !== undefined) t.command = field(data.command, 500)
        t.source = repo.git(p.root, 'rev-parse', 'HEAD')
        t.branch = repo.inspect(p.root).branch
        start(t, p, 'plan')
        break
      case 'save':
        at('draft')
        t.plan = field(data.plan, 32000)
        t.command = field(data.command, 500)
        log(t, '保存方案')
        break
      case 'refreshBase':
        at('draft')
        t.branch = repo.inspect(p.root).branch
        t.source = repo.git(p.root, 'rev-parse', 'HEAD')
        t.plan = field(data.plan, 32000)
        t.command = field(data.command, 500)
        log(t, '已切换到当前版本，请重新核对方案 · ' + t.source)
        break
      case 'approve': {
        at('draft')
        const plan = required(data.plan, 32000)
        ensure(t.branch === repo.inspect(p.root).branch, '目标分支已切换，请先切回 ' + t.branch)
        const workspace = repo.checkout(p, join(dir, 'work'), t.id, t.source)
        const steps = plan.split(/\r?\n/).flatMap((line) => {
          const m = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)/)
          return m ? [{ label: m[2], done: m[1] !== ' ' }] : []
        })
        Object.assign(t, workspace, { plan, command: field(data.command, 500), stage: 'work', steps })
        log(t, '方案已确认 · ' + t.path)
        break
      }
      case 'step': {
        ensure(['work', 'review'].includes(t.stage), '任务未处于实施或验收阶段')
        const step = Number.isInteger(data.index) && t.steps?.[data.index]
        ensure(step, '无效步骤')
        step.done = !step.done
        log(t, (step.done ? '完成' : '重新打开') + ' · ' + step.label)
        break
      }
      case 'build':
        at('work')
        repo.validate(t)
        if (data.command !== undefined) t.command = field(data.command, 500)
        t.team = data.team === true
        start(t, p, 'build', field(data.body))
        break
      case 'submit': {
        at('work')
        const sha = repo.snapshot(t)
        Object.assign(t, {
          sha,
          stage: 'review',
          passed: '',
          review: '',
          command: field(data.command ?? t.command, 500),
        })
        t.problem = ''
        log(t, '待验收 · ' + sha)
        break
      }
      case 'review':
      case 'check':
        at('review')
        repo.assertReview(t)
        if (op === 'check') {
          ensure(t.command, '请先设置测试命令')
          t.passed = ''
        }
        start(t, p, op)
        break
      case 'revise': {
        at('review')
        const body = required(data.body)
        t.chat.push({ by: '我', body })
        Object.assign(t, { stage: 'work', sha: '', passed: '', review: '', problem: '' })
        log(t, '退回修改 · ' + body)
        break
      }
      case 'sync': {
        at('review')
        t.base = repo.sync(p, t)
        Object.assign(t, { stage: 'work', sha: '', passed: '', review: '' })
        log(t, '目标分支已同步，请重新提交审查')
        break
      }
      case 'merge':
        at('review')
        ensure(!t.steps?.some((s) => !s.done), '请逐项核对方案中的清单')
        ensure(!t.command || t.passed === t.sha, '当前版本尚未通过测试')
        repo.integrate(p, t, data.sha)
        t.stage = 'done'
        t.problem = ''
        log(t, '已合并至 ' + t.branch + ' · ' + t.sha)
        break
      default:
        throw new Error('未知操作')
    }
    save()
    return t
  }
  return {
    state,
    action,
    stop: () => {
      for (const c of jobs.values()) c.abort()
    },
  }
}
