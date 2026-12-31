import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

// Require both CC Switch selectors to agree. Never combine the proxy's
// environment token with another provider's host or change the active provider.
export function selectedClaude(folder = join(homedir(), '.cc-switch')) {
  const id = JSON.parse(
    readFileSync(join(folder, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''),
  ).currentProviderClaude
  if (!id) throw Error('No Claude provider selected in CC Switch')
  const db = new DatabaseSync(join(folder, 'cc-switch.db'), { readOnly: true })
  try {
    const row = db
      .prepare(
        "SELECT settings_config, meta FROM providers WHERE app_type='claude' AND id=? AND is_current=1",
      )
      .get(id)
    if (!row) throw Error('CC Switch selection changed or is inconsistent')
    const meta = JSON.parse(row.meta || '{}')
    if (meta.apiFormat && meta.apiFormat !== 'anthropic')
      throw Error('Selected connection needs a protocol adapter')
    const settings = JSON.parse(row.settings_config)
    return messagesConnection(settings.env || {}, true)
  } finally {
    db.close()
  }
}

export function messagesConnection(env, direct = false) {
  const {
    ANTHROPIC_BASE_URL: base,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_AUTH_TOKEN: bearer,
    ANTHROPIC_API_KEY: key,
  } = env
  if (!base || !model || !(bearer || key)) throw Error('Missing Anthropic connection settings')
  if (bearer && key) throw Error('Choose a single authentication method')
  let endpoint
  try {
    endpoint = new URL(base)
  } catch {
    throw Error('Invalid API URL')
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    (endpoint.protocol !== 'https:' && !(loopback && endpoint.protocol === 'http:'))
  )
    throw Error('Use HTTPS or a local HTTP endpoint without embedded credentials')
  if (endpoint.hostname.toLowerCase().replace(/\.$/, '') === 'api.openai.com')
    throw Error('Messages requires an Anthropic-compatible endpoint')
  if (direct && (loopback || (bearer || key) === 'PROXY_MANAGED'))
    throw Error('Expected a direct provider, not a proxy placeholder')
  let path = endpoint.pathname.replace(/\/+$/, '')
  if (/\/(chat\/completions|responses)$/.test(path)) throw Error('Wrong protocol for Messages')
  if (!path.endsWith('/messages')) path += path.endsWith('/v1') ? '/messages' : '/v1/messages'
  endpoint.pathname = path
  const auth = bearer ? { Authorization: 'Bearer ' + bearer } : { 'x-api-key': key }
  return { endpoint, model, auth }
}

// Select only a saved Responses mapping on the same gateway. Do not adapt
// the active Claude token or post a Messages payload to a Responses route.
export function desktopResponses(alias, folder = join(homedir(), '.cc-switch')) {
  const current = selectedClaude(folder)
  const expected = new URL('./responses', current.endpoint)
  const db = new DatabaseSync(join(folder, 'cc-switch.db'), { readOnly: true })
  try {
    const rows = db
      .prepare(
        "SELECT settings_config, meta FROM providers WHERE app_type='claude-desktop' AND json_extract(meta, '$.apiFormat')='openai_responses'",
      )
      .all()
    const matches = []
    for (const row of rows) {
      const model = JSON.parse(row.meta).claudeDesktopModelRoutes?.[alias]?.model
      const env = JSON.parse(row.settings_config).env
      if (typeof model !== 'string' || !model || !env?.ANTHROPIC_BASE_URL) continue
      const base = env.ANTHROPIC_BASE_URL.replace(/\/+$/, '')
      if (base !== expected.href.slice(0, -'/responses'.length)) continue
      const token = env.ANTHROPIC_AUTH_TOKEN
      if (!token || token === 'PROXY_MANAGED' || env.ANTHROPIC_API_KEY) continue
      matches.push({ endpoint: expected, model, auth: { Authorization: 'Bearer ' + token } })
    }
    if (matches.length !== 1) throw Error('Need one matching saved Responses mapping on the selected gateway')
    return matches[0]
  } finally {
    db.close()
  }
}
