import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
assert.equal(process.platform, 'darwin', 'Requires macOS')
const dir = mkdtempSync(join(tmpdir(), 'adoing-mac-'))
const run = (exe, ...args) => execFileSync(exe, args, { stdio: 'inherit' })
const volume = join(dir, 'volume')
let mounted = false
try {
  if (process.argv[2] === 'build') {
    const icons = join(dir, 'icon.iconset')
    mkdirSync(icons)
    for (const size of [16, 32, 128, 256, 512])
      for (const factor of [1, 2]) {
        const n = String(size * factor)
        run(
          'sips',
          '-z',
          n,
          n,
          'src-tauri/icons/icon.png',
          '--out',
          join(icons, 'icon_' + size + 'x' + size + (factor === 2 ? '@2x' : '') + '.png'),
        )
      }
    run('iconutil', '-c', 'icns', icons, '-o', 'src-tauri/icons/icon.icns')
    const config = process.env.ADOING_BUILD_UPDATE === '1' ? ['--config', 'src-tauri/update.json'] : []
    run('node_modules/.bin/tauri', 'build', '--bundles', 'app,dmg', ...config)
  } else {
    assert.equal(process.argv[2], 'test')
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x64'
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version
    const image = 'src-tauri/target/release/bundle/dmg/ADoing_' + version + '_' + arch + '.dmg'
    run('hdiutil', 'attach', '-readonly', '-nobrowse', '-mountpoint', volume, image)
    mounted = true
    const app = join(dir, 'Applications', 'ADoing.app')
    mkdirSync(join(dir, 'Applications'))
    run('ditto', join(volume, 'ADoing.app'), app)
    run('hdiutil', 'detach', volume)
    mounted = false
    const exe = execFileSync(
      '/usr/libexec/PlistBuddy',
      ['-c', 'Print :CFBundleExecutable', join(app, 'Contents/Info.plist')],
      { encoding: 'utf8' },
    ).trim()
    assert(/^[\w.-]+$/.test(exe))
    const data = join(dir, 'data')
    mkdirSync(data)
    const marker = join(data, 'check')
    writeFileSync(marker, 'preserve')
    const child = spawn(join(app, 'Contents/MacOS', exe), [], {
      env: { ...process.env, ADOING_DESKTOP_HOME: data },
    })
    await once(child, 'spawn')
    try {
      await delay(5000)
      assert(child.exitCode === null && existsSync(join(data, 'desktop.lock')))
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        const done = once(child, 'exit')
        child.kill()
        await done
      }
    }
    rmSync(app, { recursive: true })
    assert(!existsSync(app) && readFileSync(marker, 'utf8') === 'preserve')
    console.log('DMG install, process launch, removal and data retention passed', arch)
  }
} finally {
  if (mounted) run('hdiutil', 'detach', volume)
  rmSync(dir, { recursive: true, force: true })
}
