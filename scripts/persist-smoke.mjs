// R01–R03 against a built ADoing service: failed saves never take effect, reads never write.
// Usage: node scripts/persist-smoke.mjs <ADoing-Server.exe | adoing>
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  rmdirSync,
  existsSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const binary = resolve(process.argv[2])
const dir = mkdtempSync(join(tmpdir(), 'adoing-persist-'))
const home = join(dir, 'data')
const root = join(dir, '项目')
mkdirSync(root)
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
git('init', '-b', 'main')
writeFileSync(join(root, 'base.txt'), 'ok')
git('add', '.')
git('-c', 'user.email=local@example.invalid', '-c', 'user.name=Local', 'commit', '-m', 'initial')
const target = join(home, 'workspace.json')
const held = join(home, 'workspace.held')
const disk = () => JSON.parse(readFileSync(existsSync(held) ? held : target, 'utf8'))
const row = (state, id) => state.tasks.find((t) => t.id === id)
async function blocked(fn) {
  renameSync(target, held)
  mkdirSync(target)
  try {
    await fn()
  } finally {
    rmdirSync(target)
    renameSync(held, target)
  }
}
async function session(fn) {
  const child = spawn(binary, [], {
    env: { ...process.env, ADOING_DESKTOP_HOME: home, ADOING_PORT: '0' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  const deadline = setTimeout(() => child.kill(), 60000)
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line')
    const { origin, hash } = new URL(line.split(' ')[1])
    const req = async (op, data = {}) => {
      const reply = await fetch(origin + '/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, Authorization: 'Bearer ' + hash.slice(1) },
        body: JSON.stringify({ op, ...data }),
      })
      assert.equal(reply.status, 200)
      return reply.json()
    }
    const api = async (op, data) => {
      const r = await req(op, data)
      assert.equal(r.error, undefined, `${op}: ${r.error}`)
      return r.value
    }
    await fn(api, req)
  } finally {
    child.stdin.end('stop\n')
    await exited
    clearTimeout(deadline)
  }
}

const out = {}
let pid, task, trial, trashed
await session(async (api, req) => {
  pid = (await api('register', { root })).id
  task = (await api('create', { pid, title: 'draft', goal: 'case' })).id
  trashed = await api('trash', { pid, id: task })
  await blocked(async () => {
    out.restoreError = (await req('restore', { pid, id: task, updated: trashed.updated })).error
    assert(out.restoreError, 'R01 恢复必须明确失败')
    const status = await req('trashStatus', { pid, id: task })
    assert.equal(status.error, undefined, 'R03 只读接口不应因存储不可写失败')
    assert(status.value.deleted)
    const memory = row(await api('state'), task)
    assert(memory.deleted, 'R01 内存仍在回收站')
    assert.equal(memory.updated, trashed.updated)
  })
  assert(row(disk(), task).deleted, 'R01 磁盘仍在回收站')
  await api('create', { pid, title: 'unrelated', goal: 'case' })
  assert(row(disk(), task).deleted, 'R01 无关保存不能带入失败的恢复')

  const w = await api('approve', { id: (await api('create', { pid, title: 'review', goal: 'check' })).id, plan: '- [ ] verify' })
  trial = w.id
  writeFileSync(join(w.path, 'file.txt'), 'test')
  const runs = join(w.path, '..', 'persist.runs')
  out.runs = runs
  const candidate = await api('submit', { id: trial, command: `node -e "require('fs').appendFileSync('../persist.runs','x')"` })
  out.sha = candidate.sha
  await blocked(async () => {
    assert((await req('check', { id: trial })).error, 'R02 开始检查必须失败')
    const t = row(await api('state'), trial)
    assert.equal(t.busy, '', 'R02 不留下 queued/busy')
    assert.equal(t.stage, 'review')
    assert((await req('stop', { id: trial })).error, 'R02 没有执行中的作业')
    await delay(1200)
    assert(!existsSync(runs), 'R02 不启动进程')
    const files = readdirSync(home).sort().join('|')
    const bytes = readFileSync(held, 'utf8')
    for (const op of ['state', 'diagnostics', 'history', 'fileList']) await api(op, { pid })
    await api('trashStatus', { pid, id: task })
    await api('monitor', { pid, id: trial })
    assert.equal(readdirSync(home).sort().join('|'), files, 'R03 纯读不写文件')
    assert.equal(readFileSync(held, 'utf8'), bytes, 'R03 纯读不改数据')
  })
  assert.equal(row(disk(), trial).busy, '')
})
await session(async (api, req) => {
  const s = await api('state')
  assert(row(s, task).deleted, 'R01 重启后仍在回收站')
  assert.equal(row(s, trial).busy, '')
  assert.equal(row(s, trial).stage, 'review')
  const restored = await api('restore', { pid, id: task })
  assert.equal(restored.deleted, null)
  assert((await req('restore', { pid, id: task })).error, '只恢复一次')
  await api('check', { id: trial })
  let t
  for (let i = 0; i < 200; i++) {
    t = row(await api('state'), trial)
    if (!t.busy) break
    await delay(100)
  }
  assert.equal(t.passed, out.sha, 'R02 重启后可再执行一次')
  assert.equal(readFileSync(out.runs, 'utf8'), 'x', 'R02 进程只运行一次')
  assert.equal(row(await api('state'), task).events.filter((e) => e.text === '从回收站恢复').length, 1)
})
rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
console.log('persist-smoke ok', JSON.stringify({ binary, restoreError: out.restoreError }))
