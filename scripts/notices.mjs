import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
const cargo = JSON.parse(
  execFileSync(
    'cargo',
    [
      'metadata',
      '--locked',
      '--offline',
      '--format-version',
      '1',
      '--filter-platform',
      'x86_64-pc-windows-msvc',
      '--manifest-path',
      'src-tauri/Cargo.toml',
    ],
    { maxBuffer: 30000000 },
  ),
)
const npm = JSON.parse(readFileSync('package-lock.json')).packages
const parts = new Map(),
  list = [],
  missing = []
function add(project, path, license, url) {
  const ids = []
  for (const file of readdirSync(path, { withFileTypes: true })) {
    if (!file.isFile() || !/^(license|licence|notice|copyright|copying)([-_.]|$)/i.test(file.name))
      continue
    const body = readFileSync(join(path, file.name), 'utf8').replaceAll('\r', '').trim()
    if (!body) continue
    if (!parts.has(body)) parts.set(body, parts.size + 1)
    ids.push(parts.get(body))
  }
  if (!ids.length) {
    let extra
    if (project.startsWith('webview2-com'))
      extra = readFileSync('scripts/licenses/webview2-rs.txt', 'utf8')
    if (project.startsWith('alloc-stdlib '))
      extra = readFileSync('scripts/licenses/alloc-stdlib.txt', 'utf8')
    if (project.startsWith('is-mobile '))
      extra = readFileSync(join(path, 'README.md'), 'utf8')
        .split('Copyright (c)')
        .slice(1)
        .map((v) => 'Copyright (c)' + v)
        .join('')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
    if (project.startsWith('@ant-design/icons-svg '))
      extra = readFileSync('node_modules/@ant-design/icons/LICENSE', 'utf8')
    if (project.startsWith('tauri-plugin '))
      extra = readFileSync(
        join(dirname(cargo.packages.find((x) => x.name === 'tauri').manifest_path), 'LICENSE-MIT'),
        'utf8',
      )
    if (project.startsWith('selectors '))
      extra = Array.from(parts.keys()).find((text) =>
        text.startsWith('Mozilla Public License Version 2.0'),
      )
    if (extra) {
      const key = extra.replaceAll('\r', '').trim()
      if (!parts.has(key)) parts.set(key, parts.size + 1)
      ids.push(parts.get(key))
    }
  }
  list.push([project, license, url, ids.length ? '#' + ids.join(', #') : ''].join('  ').trimEnd())
  if (!ids.length) missing.push(project)
}
for (const c of cargo.packages)
  if (c.source)
    add(
      c.name + ' ' + c.version,
      dirname(c.manifest_path),
      c.license || '',
      c.repository || 'https://crates.io/crates/' + c.name,
    )
for (const [path, p] of Object.entries(npm))
  if (path && !p.dev) {
    const name = path.split('node_modules/').at(-1)
    add(name + ' ' + p.version, path, p.license || '', 'https://www.npmjs.com/package/' + name)
  }
writeFileSync(
  'src-tauri/THIRD_PARTY_NOTICES.txt',
  [
    'ADoing ' + npm[''].version + ' | Third-party software',
    'Dependency inventory (including build dependencies), with available notices and license texts. Unmodified Rust crate sources are available at https://crates.io/crates/{name}/{version}.',
    ...list.sort(),
    '',
    ...Array.from(parts, ([text, id]) => '\n--- #' + id + ' ---\n' + text),
  ]
    .join('\n')
    .replace(/[ \t]+$/gm, '') + '\n',
)
console.log('Packages:', list.length, 'Unique texts:', parts.size, 'No top-level license file:', missing)
