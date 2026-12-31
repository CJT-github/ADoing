import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
const binary = resolve(process.argv[2])
const dir = mkdtempSync(join(tmpdir(), 'adoing-service-'))
const root = join(dir, '项目')
mkdirSync(root)
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
git('init', '-b', 'main')
writeFileSync(join(root, 'check.txt'), 'ok')
git('add', '.')
git('-c', 'user.email=local@example.invalid', '-c', 'user.name=Local', 'commit', '-m', 'initial')
async function run(restart) {
  const child = spawn(binary, [], {
    env: { ...process.env, ADOING_DESKTOP_HOME: join(dir, 'data'), ADOING_PORT: '0' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  const deadline = setTimeout(() => child.kill(), 30000)
  let edge
  try {
    const lines = createInterface({ input: child.stdout })
    const [line] = await Promise.race([
      once(lines, 'line'),
      exited.then(() => {
        throw Error('server exited before ready')
      }),
    ])
    const endpoint = new URL(line.split(' ')[1])
    assert.equal(endpoint.hostname, '127.0.0.1')
    const { origin, hash } = endpoint
    const token = hash.slice(1)
    assert.equal(token.length, 32)
    const post = (data, key = token, source = origin) =>
      fetch(origin + '/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: source, Authorization: 'Bearer ' + key },
        body: JSON.stringify(data),
      })
    const api = async (op, data = {}) => {
      const reply = await post({ op, ...data })
      assert.equal(reply.status, 200)
      const result = await reply.json()
      assert.equal(result.error, undefined)
      return result.value
    }
    const html = await (await fetch(origin)).text()
    const script = html.match(/src="([^"]+\.js)"/)?.[1]
    assert(script)
    assert((await (await fetch(new URL(script, origin))).text()).length > 10000)
    assert.equal((await post({ op: 'state' }, 'bad')).status, 403)
    assert.equal((await post({ op: 'state' }, token, 'https://invalid.example')).status, 403)
    if (!restart) {
      const { id } = await api('register', { root })
      const t = await api('create', { pid: id, title: 'private-title', goal: 'never-in-logs' })
      await api('tags', { id: t.id, updated: t.updated, tags: ['one', 'two'] })
      // Delete a task while its managed command runs; the stop must settle before it is recycled.
      const w = await api('approve', {
        id: (await api('create', { pid: id, title: 'recycle', goal: 'stop' })).id,
        plan: '- [ ] stop',
      })
      writeFileSync(join(w.path, 'x.txt'), 'x')
      const hold = `node -e "require('fs').writeFileSync('../svc.started','1');setTimeout(()=>{},60000)"`
      await api('submit', { id: w.id, command: hold })
      await api('check', { id: w.id })
      const started = join(w.path, '..', 'svc.started')
      for (let i = 0; i < 300 && !existsSync(started); i++) await delay(50)
      assert(existsSync(started), 'managed command did not start')
      const removed = await api('trash', { id: w.id, pid: id })
      assert(removed.deleted && removed.trashInfo.status === 'running')
    }
    const state = await api('state')
    assert.equal(state.projects.length, 1)
    assert.deepEqual(state.tasks.find((t) => t.title === 'private-title').tags, ['one', 'two'])
    const recycled = state.tasks.find((t) => t.title === 'recycle')
    assert(recycled.deleted && recycled.paused && !recycled.busy && !recycled.trashing)
    if (restart) {
      const back = await api('restore', { id: recycled.id, pid: recycled.pid })
      assert(!back.deleted && back.paused && !back.preview)
      assert.equal(back.stage, 'review')
    }
    const log = await api('serviceLog', { full: true })
    assert(
      log.length > 0 &&
        !log.includes('private-title') &&
        !log.includes(token) &&
        !log.includes(root) &&
        !log.includes('never-in-logs'),
    )
    if (process.platform === 'win32' && !restart) {
      const { chromium } = await import('playwright-core')
      edge = await chromium.launch({ channel: 'msedge', headless: true })
      const page = await edge.newPage()
      await page.addInitScript(() => localStorage.setItem('adoing.language', 'zh'))
      await page.goto(endpoint.href)
      await page.locator('.card').filter({ hasText: '#one' }).waitFor({ timeout: 8000 })
      assert.equal(page.url(), origin + '/')
      await page.reload()
      await page.locator('.card').filter({ hasText: '#two' }).waitFor({ timeout: 8000 })
    }
  } finally {
    if (edge) await edge.close()
    if (child.exitCode === null) child.stdin.end('stop\n')
    const [code] = await exited
    clearTimeout(deadline)
    assert.equal(code, 0)
  }
}
try {
  await run(false)
  await run(true)
  console.log('Standalone HTTP, assets, access checks, Git, tags, logs, restart OK', process.platform)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
