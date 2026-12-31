// Opt in explicitly. Only synthetic conversations and a new temporary Git repository.
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { messagesConnection, selectedClaude, desktopResponses } from './live-connection.mjs'
const binary = resolve(process.argv[2])
const cap = Number(process.argv[3]?.match(/^--allow-([1-9]|10)$/)?.[1])
assert(cap, 'Requires explicit --allow-1 through --allow-10')
const flags = process.argv.slice(4)
const seen = new Set()
for (const flag of flags) {
  const key = flag.split('=')[0]
  assert(
    !seen.has(key) &&
      (/^--(cc-switch-current|main-only|nonstream)$/.test(flag) ||
        /^--(cc-switch-responses|messages-model)=[a-zA-Z0-9_.:/-]{1,128}$/.test(flag)),
    'Unknown, empty or duplicate live option',
  )
  seen.add(key)
}
const direct = flags.includes('--cc-switch-current')
const mapping = flags.find((v) => v.startsWith('--cc-switch-responses='))?.split('=')[1]
assert(!(direct && mapping))
const modelOverride = flags.find((v) => v.startsWith('--messages-model='))?.split('=')[1]
if (modelOverride) assert(direct, 'An explicit model requires --cc-switch-current')
const {
  endpoint,
  model: configuredModel,
  auth,
} = mapping ? desktopResponses(mapping) : direct ? selectedClaude() : messagesConnection(process.env)
const model = modelOverride ?? configuredModel
if (modelOverride) console.log('Using an explicit Messages model for this run only')
console.log(
  'Connection',
  mapping
    ? 'CC Switch saved Responses mapping'
    : direct
      ? 'CC Switch selected Claude provider'
      : 'Anthropic environment',
  'cap',
  cap,
)
const nonce = randomUUID()
const relayToken = randomUUID()
const anthropicBearer = !!auth.Authorization
let count = 0
let blocked = false
function classifyFailure(body) {
  const labels = [
    [/insufficient|quota|balance|credit|余额|额度/i, 'quota'],
    [/authentication|unauthorized|invalid.*key|token expired|鉴权/i, 'authentication'],
    [/unsupported model|model.{0,40}(not found|not exist|invalid|unavailable)|模型不存在/i, 'model'],
    [/上游未能完成请求|upstream.{0,30}fail/i, 'upstream failure'],
    [/access denied|permission|not allowed|无权限|禁止/i, 'denied'],
    [/no available|provider unavailable|overload|无可用/i, 'provider unavailable'],
    [/unsupported.*stream|stream.*required/i, 'stream mode'],
    [/max_tokens|context length/i, 'token limit'],
    [/route|no handler|page not found|endpoint/i, 'route'],
    [/<!doctype|<html/i, 'HTML'],
  ]
  return labels.find(([re]) => re.test(body))?.[1] || (body ? 'unclassified' : 'empty')
}
const proxy = createServer(async (q, r) => {
  if (
    blocked ||
    (anthropicBearer
      ? q.headers.authorization !== 'Bearer ' + relayToken || q.headers['x-api-key']
      : q.headers['x-api-key'] !== relayToken || q.headers.authorization) ||
    q.method !== 'POST' ||
    q.url !== '/' + nonce + (mapping ? '/responses' : '/messages') ||
    count >= cap
  )
    return r.writeHead(403).end()
  try {
    q.setEncoding('utf8')
    let body = ''
    for await (const part of q) body += part
    assert(!body.toLowerCase().includes(tmpdir().toLowerCase().replaceAll('\\', '\\\\')))
    assert(body.includes('SYNTHETIC-09') && JSON.parse(body).model === model)
    if (blocked || count >= cap) return r.writeHead(403).end()
    const index = ++count
    const result = await fetch(endpoint, {
      method: 'POST',
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(120000),
      headers: {
        ...auth,
        ...(mapping ? {} : { 'anthropic-version': '2023-06-01' }),
        'content-type': 'application/json',
      },
    })
    const type = result.headers.get('content-type') || ''
    console.log('Request', index, 'HTTP', result.status, type.split(';')[0])
    if (!result.ok) {
      // Keep provider error bodies out of logs. Do not trigger a paid retry on malformed payloads.
      blocked = true
      console.log('Upstream error category', classifyFailure(await result.text()))
      return r.writeHead(result.status).end()
    }
    r.writeHead(200, { 'content-type': type })
    Readable.fromWeb(result.body)
      .on('error', () => r.destroy())
      .pipe(r)
  } catch (err) {
    blocked = true
    const code = err.cause?.code || err.name
    console.log('Relay error', /^[A-Z_0-9]{2,45}$/.test(code) ? code : 'transport or validation')
    if (!r.headersSent) r.writeHead(400)
    r.end()
  }
})
function repo(dir, name) {
  const root = join(dir, name)
  mkdirSync(root)
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  git('init', '-b', 'main')
  writeFileSync(join(root, 'base.txt'), 'ok')
  git('add', '.')
  git('-c', 'user.email=local@example.invalid', '-c', 'user.name=Local', 'commit', '-m', 'initial')
  return root
}
async function service(home, fn) {
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      ANTHROPIC_AUTH_TOKEN: undefined,
      ANTHROPIC_API_KEY: undefined,
      ADOING_DESKTOP_HOME: home,
      ADOING_PORT: '0',
      ADOING_LIVE_RELAY: relayToken,
    },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line')
    const url = new URL(line.split(' ')[1])
    const req = async (op, data = {}) => {
      const reply = await fetch(url.origin + '/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: url.origin,
          Authorization: 'Bearer ' + url.hash.slice(1),
        },
        body: JSON.stringify({ op, ...data }),
      })
      return reply.json()
    }
    const api = async (op, data) => {
      const r = await req(op, data)
      if (r.error) throw Error(`Local operation failed: ${op}`)
      return r.value
    }
    await fn({ url: url.href, api, req })
  } finally {
    child.stdin.end('stop\n')
    await exited
  }
}

const dir = mkdtempSync(join(tmpdir(), 'adoing-live-'))
await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
try {
  await service(join(dir, 'data'), async ({ api }) => {
    const { id: pid } = await api('register', { root: repo(dir, 'synthetic') })
    const profile = await api('profile', {
      name: 'live',
      kind: mapping ? 'responses' : 'anthropic',
      key: '${ADOING_LIVE_RELAY}',
      anthropicBearer,
      model,
      stream: !process.argv.includes('--nonstream'),
      base: 'http://127.0.0.1:' + proxy.address().port + '/' + nonce,
    })
    await api('roles', {
      plan: profile.id,
      build: profile.id,
      lead: profile.id,
      review: profile.id,
      rolesVersion: (await api('state')).rolesVersion,
    })
    async function idle(id) {
      let live = false
      for (let i = 0; i < 1600; i++) {
        const t = (await api('state')).tasks.find((x) => x.id === id)
        live ||= t.events.some((e) => e.outputKind === 'generating')
        if (!t.busy) {
          console.log(
            'Settled',
            JSON.stringify({
              attempts: t.modelActivity?.map((x) => x.status),
              tokens: t.tokens,
              live,
              http: t.modelActivity?.flatMap((x) => x.phases.map((s) => s.http).filter(Boolean)),
              actors: t.modelActivity?.map((x) => x.actor),
              ok: !t.problem,
            }),
          )
          return t
        }
        await delay(200)
      }
      throw Error('Timeout')
    }
    const main = await api('conversation', {
      pid,
      title: 'SYNTHETIC-09',
      goal: 'SYNTHETIC-09',
    })
    await api('chat', {
      id: main.id,
      pid,
      body: '请画一张流程说明图，三步依次是需求登记、人工审核、上线。',
    })
    const result = await idle(main.id)
    const design = result.chat.find((m) => m.designs?.length)?.designs[0]
    const diagram =
      design?.kind === 'diagram' &&
      (
        await api('prototype', {
          pid,
          id: main.id,
          message: design.message,
          version: design.version,
        })
      ).includes('人工审核')
    console.log('Main diagram', !!diagram)
    assert(!result.problem && diagram, 'Main did not produce the requested diagram')
    if (cap < 3 || process.argv.includes('--main-only')) {
      assert(diagram)
      return
    }
    const goal =
      cap === 3
        ? '仅新增 first.txt 内容为 alpha 及 second.txt 内容为 beta，单一分工。'
        : cap < 5
          ? '仅新增 first.txt 内容为 alpha 及 second.txt 内容为 beta。拆分为两项，第二项依赖第一项。'
          : '仅新增 first.txt 内容为 alpha，再新增 second.txt 内容为 beta。第一批只做 first.txt，负责人必须设置 followUp 为 true，收到结果后再增派第二批完成 second.txt，第二批 after 引用第一个分工。不要修改其他文件。'
    const task = await api('create', { pid, title: 'SYNTHETIC-09', goal })
    const w = await api('approve', { id: task.id, plan: '- [ ] ' + goal })
    await api('build', { pid, id: w.id, team: cap > 3 })
    const done = await idle(w.id)
    const files = ['first.txt', 'second.txt'].every(
      (name, i) =>
        existsSync(join(w.path, name)) &&
        readFileSync(join(w.path, name), 'utf8').trim() === ['alpha', 'beta'][i],
    )
    const expanded = done.events.some((e) => e.text.includes('负责人新增 1 项分工'))
    const dependency = done.workers?.jobs?.[1]?.after?.includes(0)
    const completed = done.workers?.done?.length
    console.log(
      'Team',
      JSON.stringify({
        files,
        expanded,
        dependency,
        completed,
        published: done.workers?.published,
        workers: done.workers?.jobs.length,
      }),
    )
    if (cap >= 5)
      assert(
        dependency && completed === 2 && done.workers.published === true,
        'Incomplete cross-batch handoff',
      )
    assert(diagram && files && (cap < 5 || expanded) && !done.problem)
  })
} finally {
  console.log('Total upstream requests', count)
  proxy.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
