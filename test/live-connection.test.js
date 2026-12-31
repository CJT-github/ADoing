import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { messagesConnection, selectedClaude, desktopResponses } from '../scripts/live-connection.mjs'

const config = { ANTHROPIC_MODEL: 'demo', ANTHROPIC_AUTH_TOKEN: 'synthetic' }
test('Messages preserves a gateway prefix, version and full endpoint', () => {
  for (const suffix of ['', '/', '/v1', '/v1/', '/v1/messages', '/v1/messages/']) {
    const { endpoint, auth } = messagesConnection({
      ...config,
      ANTHROPIC_BASE_URL: 'https://example.invalid/relay' + suffix,
    })
    assert.equal(endpoint.href, 'https://example.invalid/relay/v1/messages')
    assert.deepEqual(auth, { Authorization: 'Bearer synthetic' })
  }
  for (const bad of [
    'https://api.openai.com/v1',
    'https://example.invalid/v1/responses',
    'https://example.invalid/v1/chat/completions',
    'http://example.invalid',
    'https://user:token@example.invalid',
    'https://example.invalid/?secret=1',
  ]) {
    assert.throws(() => messagesConnection({ ...config, ANTHROPIC_BASE_URL: bad }))
  }
})

test('CC Switch selection pairs the current endpoint, model and token, never the stale provider', () => {
  const dir = mkdtempSync(join(tmpdir(), 'adoing-config-'))
  try {
    const db = new DatabaseSync(join(dir, 'cc-switch.db'))
    db.exec('CREATE TABLE providers(id TEXT,app_type TEXT,is_current INTEGER,settings_config TEXT,meta TEXT)')
    const put = db.prepare('INSERT INTO providers VALUES (?,?,?,?,?)')
    put.run(
      'old',
      'claude',
      0,
      JSON.stringify({ env: { ...config, ANTHROPIC_BASE_URL: 'https://api.openai.com/v1' } }),
      '{}',
    )
    put.run(
      'live',
      'claude',
      1,
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'https://example.invalid/relay',
          ANTHROPIC_MODEL: 'active',
          ANTHROPIC_API_KEY: 'example',
        },
      }),
      '{}',
    )
    const meta = JSON.stringify({
      apiFormat: 'openai_responses',
      claudeDesktopModelRoutes: { demo: { model: 'configured' } },
    })
    const saved = (base) =>
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: base, ANTHROPIC_AUTH_TOKEN: 'paired' } })
    put.run('other', 'claude-desktop', 0, saved('https://other.invalid/relay/v1'), meta)
    put.run('paired', 'claude-desktop', 0, saved('https://example.invalid/relay/v1/'), meta)
    db.close()
    const select = (id) =>
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ currentProviderClaude: id }))
    select('old')
    assert.throws(() => selectedClaude(dir), /selection/)
    assert.throws(() => desktopResponses('demo', dir), /selection/)
    select('live')
    const { endpoint, model, auth } = selectedClaude(dir)
    assert.equal(endpoint.href, 'https://example.invalid/relay/v1/messages')
    assert.equal(model, 'active')
    assert.deepEqual(auth, { 'x-api-key': 'example' })
    const paired = desktopResponses('demo', dir)
    assert.equal(paired.endpoint.href, 'https://example.invalid/relay/v1/responses')
    assert.equal(paired.model, 'configured')
    assert.deepEqual(paired.auth, { Authorization: 'Bearer paired' })
    assert.throws(() => desktopResponses('unknown', dir), /one matching/)
    const extra = new DatabaseSync(join(dir, 'cc-switch.db'))
    extra
      .prepare('INSERT INTO providers VALUES (?,?,?,?,?)')
      .run('duplicate', 'claude-desktop', 0, saved('https://example.invalid/relay/v1'), meta)
    extra.close()
    assert.throws(() => desktopResponses('demo', dir), /one matching/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
