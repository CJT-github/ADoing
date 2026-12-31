import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json'))
const { version } = config
assert.match(version, /^\d+\.\d+\.\d+$/)
assert.equal(JSON.parse(readFileSync('package.json')).version, version)
assert.equal(readFileSync('src-tauri/Cargo.toml', 'utf8').match(/^version = "(.+)"$/m)?.[1], version)
const dir = join('.cache', 'releases', 'v' + version)
const names = {
  'windows-x86_64': `ADoing_${version}_x64-setup.exe`,
  'darwin-x86_64': `ADoing_${version}_x64.app.tar.gz`,
  'darwin-aarch64': `ADoing_${version}_aarch64.app.tar.gz`,
}

if (process.argv[2] === 'build') {
  const windows = process.platform === 'win32'
  const target =
    (windows ? 'windows' : process.platform) + '-' + { x64: 'x86_64', arm64: 'aarch64' }[process.arch]
  assert(names[target], 'Unsupported update target: ' + target)
  const env = { ...process.env, ADOING_BUILD_UPDATE: '1' }
  if (!env.TAURI_SIGNING_PRIVATE_KEY) {
    const key = join(homedir(), '.tauri', 'adoing', 'updater.key')
    assert(existsSync(key), 'Set TAURI_SIGNING_PRIVATE_KEY or provide ' + key)
    assert.equal(readFileSync(key + '.pub', 'utf8').trim(), config.plugins.updater.pubkey)
    env.TAURI_SIGNING_PRIVATE_KEY = key
  }
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= ''
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', windows ? 'bundle' : 'bundle:mac'], {
    stdio: 'inherit',
    env,
  })
  const bundle = join(env.CARGO_TARGET_DIR || 'src-tauri/target', 'release', 'bundle')
  const source = windows ? join(bundle, 'nsis', names[target]) : join(bundle, 'macos', 'ADoing.app.tar.gz')
  mkdirSync(dir, { recursive: true })
  for (const suffix of ['', '.sig']) copyFileSync(source + suffix, join(dir, names[target] + suffix))
} else {
  assert.equal(process.argv[2], 'manifest')
}

// Run again after gathering all platforms' signed files into the same directory.
const platforms = {}
const repo = config.plugins.updater.endpoints[0].replace(/\/latest\/download\/latest\.json$/, '')
for (const [target, name] of Object.entries(names)) {
  const path = join(dir, name)
  if (!existsSync(path) && !existsSync(path + '.sig')) continue
  assert(existsSync(path), 'Missing artifact: ' + name)
  const signature = readFileSync(path + '.sig', 'utf8').trim()
  const comment = Buffer.from(signature, 'base64').toString().split('\n')[2]
  assert(comment?.split('\t').includes('version:' + version), 'Wrong or missing signed version: ' + name)
  platforms[target] = { signature, url: `${repo}/download/v${version}/${name}` }
}
assert(Object.keys(platforms).length, 'No signed packages in ' + dir)
const notes = process.env.ADOING_RELEASE_NOTES || ''
const manifest = { version, notes, pub_date: new Date().toISOString(), platforms }
writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log('GitHub Release v' + version, dir, Object.keys(platforms))
