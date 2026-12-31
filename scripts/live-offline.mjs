// Run the actual smoke runner with a loopback Messages fixture, never a user profile.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

const lead = (name, after, followUp) =>
  JSON.stringify({
    jobs: [{ title: 'create ' + name, write: [name], after }],
    followUp,
  })
const worker = (path, content) => JSON.stringify({ summary: 'done', files: [{ path, content }] })
const answers = [
  '```diagram\n{"name":"流程","card":"flow","steps":["需求登记","人工审核","上线"]}\n```',
  lead('first.txt', [], true),
  worker('first.txt', 'alpha'),
  lead('second.txt', [0], false),
  worker('second.txt', 'beta'),
]

async function run(cap, status, expected) {
  let count = 0
  const server = createServer(async (q, r) => {
    assert.equal(q.url, '/relay/v1/messages')
    if (cap === 5) {
      assert.equal(q.headers.authorization, 'Bearer synthetic')
      assert(!q.headers['x-api-key'])
    } else {
      assert.equal(q.headers['x-api-key'], 'synthetic')
      assert(!q.headers.authorization)
    }
    q.setEncoding('utf8')
    let body = ''
    for await (const chunk of q) body += chunk
    assert(body.includes('SYNTHETIC-09'))
    assert(JSON.parse(body).stream)
    const text = answers[count++]
    if (status !== 200) return r.writeHead(status).end('unknown route: do-not-log')
    r.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [
      { type: 'message_start', message: { usage: { input_tokens: 5 } } },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      },
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 2 },
      },
      { type: 'message_stop' },
    ])
      r.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
    r.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const proc = spawn(
      process.execPath,
      [fileURLToPath(new URL('./live-smoke.mjs', import.meta.url)), process.argv[2], '--allow-' + cap],
      {
        env: {
          ...process.env,
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/relay/v1',
          ANTHROPIC_API_KEY: cap === 5 ? undefined : 'synthetic',
          ANTHROPIC_AUTH_TOKEN: cap === 5 ? 'synthetic' : undefined,
          ANTHROPIC_MODEL: 'synthetic',
        },
        windowsHide: true,
      },
    )
    let log = ''
    proc.stdout.setEncoding('utf8').on('data', (part) => (log += part))
    proc.stderr.setEncoding('utf8').on('data', (part) => (log += part))
    const [code] = await once(proc, 'exit')
    assert(!log.includes('do-not-log'))
    assert.equal(count, expected, log)
    assert(log.includes('Total upstream requests ' + count), log)
    assert.equal(code === 0, status === 200, log)
    if (status !== 200) assert(log.includes('HTTP ' + status) && log.includes('category route'), log)
    if (count === 5) assert(log.includes('"published":true'), log)
    console.log('Loopback', status, 'cap', cap, 'requests', count, 'passed')
  } finally {
    server.close()
  }
}
await run(5, 404, 1)
await run(5, 503, 1)
await run(1, 200, 1)
await run(5, 200, 5)
