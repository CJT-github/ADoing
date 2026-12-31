import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { studio } from '../lib/studio.js'
import { git } from '../lib/repo.js'
import { createApp } from '../server.js'
import { setTimeout as sleep } from 'node:timers/promises'

function fixture(test, runner) {
  const root = mkdtempSync(join(tmpdir(), 'ad-验证 '))
  const dir = mkdtempSync(join(tmpdir(), 'ad-数据 '))
  test.after(() => {
    for (const path of [root, dir]) rmSync(path, { recursive: true, force: true, maxRetries: 3 })
  })
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Local QA')
  git(root, 'config', 'user.email', 'qa@localhost')
  writeFileSync(join(root, 'before'), 'fixed')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'baseline')
  const { action, state } = studio(dir, runner)
  const p = action('register', { root })
  const create = (title = '更新') => action('create', { pid: p.id, title, goal: '增加文件' })
  const start = (name, command = '') => {
    const t = create(name)
    action('approve', { id: t.id, plan: '手动添加', command })
    writeFileSync(join(t.path, name), name)
    action('submit', { id: t.id })
    return t
  }
  return { root: p.root, dir, action, create, start, state }
}

async function idle(t) {
  for (let i = 0; i < 200 && t.busy; i++) await sleep(25)
  assert.equal(t.busy, '')
}

test('并行分支 · 只能合并确认过的版本，分支前移需同步', async (test) => {
  const { root, dir, action, start } = fixture(test)
  const a = start('one', 'node -e "process.exit(0)"'),
    b = start('two')
  assert.notEqual(a.path, b.path)
  assert.match(action('diff', { id: a.id }).patch, /one/)
  assert.throws(() => action('merge', a), /测试/)
  action('check', a)
  await idle(a)
  assert.equal(a.passed, a.sha, a.problem)
  assert.throws(() => action('merge', { ...a, sha: 'stale' }), /过期/)
  action('merge', a)
  assert.throws(() => action('merge', b), /同步/)
  action('sync', b)
  action('submit', b)
  action('merge', b)
  for (const name of ['one', 'two']) assert.equal(readFileSync(join(root, name), 'utf8'), name)
  assert.equal(studio(dir).state.tasks.filter((x) => x.stage === 'done').length, 2)
})

test('审查后被改动或测试失败不能合并', async (test) => {
  const { action, start } = fixture(test)
  const t = start('first')
  writeFileSync(join(t.path, 'unreviewed'), '!')
  assert.throws(() => action('merge', t), /变动/)
  action('revise', { ...t, body: '检查变更' })
  action('submit', { ...t, command: 'node -e "process.exit(1)"' })
  action('check', t)
  await idle(t)
  assert.match(t.problem, /退出码 1/)
  assert.throws(() => action('merge', t), /测试/)
})

test('模拟执行器 · 讨论、规划、实施、审查按角色和目录运行', async (test) => {
  const calls = []
  const { root, action, create } = fixture(test, async ({ role, cwd, model }) => {
    calls.push([role, cwd, model])
    if (role === 'build') writeFileSync(join(cwd, 'created'), 'result')
    return { text: role + ' reply', tokens: 10 }
  })
  action('settings', { plan: 'A', build: 'B', review: 'C' })
  const t = create()
  assert.throws(() => action('build', t), /阶段/)
  action('chat', { ...t, body: '讨论一下' })
  await idle(t)
  action('plan', t)
  await idle(t)
  assert.equal(t.plan, 'plan reply')
  action('approve', t)
  action('build', t)
  await idle(t)
  action('submit', t)
  action('review', t)
  await idle(t)
  assert.equal(t.tokens, 40)
  assert.equal(t.review, 'review reply')
  assert.deepEqual(calls, [
    ['chat', root, 'A'],
    ['plan', root, 'A'],
    ['build', t.path, 'B'],
    ['review', t.path, 'C'],
  ])
})

test('中断与重启后可继续', async (test) => {
  const { dir, action, create } = fixture(
    test,
    ({ signal }) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  )
  const t = create()
  action('plan', t)
  assert.throws(() => action('plan', t), /运行/)
  assert.equal(studio(dir).state.tasks[0].busy, '')
  action('stop', t)
  await idle(t)
  assert.match(t.problem, /手动停止/)
})

test('HTTP 接口拒绝跨站和缺失来源的写入', async (test) => {
  const { dir } = fixture(test)
  const app = createApp(dir)
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  test.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  for (const origin of ['http://invalid.test', '', url]) {
    const res = await fetch(url + '/action', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: '{"op":"settings"}',
    })
    assert.equal(res.status, origin === url ? 200 : 403)
  }
  assert.equal((await fetch(url + '/state')).status, 200)
})

test('显式启用子任务，逐项验收后合并', async (test) => {
  let dispatched
  const { action, create } = fixture(test, async ({ team, cwd }) => {
    dispatched = team
    writeFileSync(join(cwd, 'new'), 'ok')
    return { text: 'done' }
  })
  const t = create('清单')
  action('approve', { id: t.id, plan: '- [ ] 浏览内容\n- [x] 提交前核对' })
  action('build', { id: t.id, team: true })
  await idle(t)
  assert.equal(dispatched, true)
  action('submit', t)
  assert.throws(() => action('merge', t), /清单/)
  action('step', { id: t.id, index: 0 })
  action('merge', t)
  assert.equal(t.stage, 'done')
})
