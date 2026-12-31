// Writes data with an earlier ADoing service, then opens the same directory with the new one.
// Usage: node scripts/compat-smoke.mjs <old ADoing-Server> <new ADoing-Server>
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const [older, newer] = process.argv.slice(2).map((p) => resolve(p))
const dir = mkdtempSync(join(tmpdir(), 'adoing-compat-'))
const root = join(dir, 'repo')
mkdirSync(root)
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
git('init', '-b', 'main')
writeFileSync(join(root, 'a.txt'), 'a')
git('add', '.')
git('-c', 'user.email=local@example.invalid', '-c', 'user.name=Local', 'commit', '-m', 'initial')

async function session(binary, work) {
  const child = spawn(binary, [], {
    env: { ...process.env, ADOING_DESKTOP_HOME: join(dir, 'data'), ADOING_PORT: '0' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line')
    const endpoint = new URL(line.split(' ')[1])
    const api = async (op, data = {}) => {
      const reply = await fetch(endpoint.origin + '/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: endpoint.origin,
          Authorization: 'Bearer ' + endpoint.hash.slice(1),
        },
        body: JSON.stringify({ op, ...data }),
      })
      const result = await reply.json()
      if (result.error) throw Error(result.error)
      return result.value
    }
    return await work(api)
  } finally {
    child.stdin.end('stop\n')
    const [code] = await exited
    assert.equal(code, 0)
  }
}

try {
  const before = await session(older, async (api) => {
    const { id } = await api('register', { root })
    const kept = await api('create', { pid: id, title: 'kept', goal: 'old record' })
    await api('tags', { id: kept.id, updated: kept.updated, tags: ['legacy'] })
    const done = await api('approve', {
      id: (await api('create', { pid: id, title: 'trashed', goal: 'old recycle' })).id,
      plan: '- [ ] keep',
    })
    await api('trash', { id: done.id })
    return api('state')
  })
  await session(newer, async (api) => {
    const s = await api('state')
    assert.deepEqual(
      s.tasks.map((t) => [t.id, t.title, t.stage]),
      before.tasks.map((t) => [t.id, t.title, t.stage]),
    )
    const kept = s.tasks.find((t) => t.title === 'kept')
    assert.deepEqual(kept.tags, ['legacy'])
    const old = s.tasks.find((t) => t.title === 'trashed')
    const original = before.tasks.find((t) => t.id === old.id)
    assert.equal(old.deleted, original.deleted)
    if (process.argv.includes('--from-012')) {
      assert(original.trashInfo?.status, '0.12.0 writes the pre-deletion status')
      assert.deepEqual(old.trashInfo, original.trashInfo, 'keep the entire recorded recycle status')
    } else {
      assert(old.deleted && !old.trashInfo, 'old recycle entries keep their record without invented status')
    }
    const back = await api('restore', { id: old.id, pid: old.pid })
    assert(!back.deleted)
    assert.equal(back.stage, 'work')
  })
  console.log('PASS data written by the earlier service opens, lists and restores in the new one')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
