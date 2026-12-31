// Exercise the packaged UI with controlled IPC replies, without replacing the installed app.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
let browser
try {
  browser = await chromium.launch()
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1100, height: 700 } })
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => {
    localStorage.setItem('adoing.onboarding', 'later')
    window.isTauri = true
    window.installs = []
    let checks = 0
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      async invoke(cmd, args) {
        if (cmd === 'request') return { tasks: [], projects: [], profiles: [], skills: [], roles: {} }
        if (cmd === 'check_update') {
          checks++
          if (checks === 1) throw '检查更新失败，请检查网络后重试。'
          if (checks === 2) return null
          return { version: '9.1.0', notes: '更新说明示例' }
        }
        if (cmd === 'install_update') {
          window.installs.push(args.version)
          args.progress.onmessage({ received: 50, total: 100 })
          await new Promise((resolve) => {
            window.finish = resolve
          })
          throw '更新包签名校验失败，已取消安装。'
        }
      },
    }
  })
  await page.goto(server.resolvedUrls.local[0])
  await page.getByTitle('关于 ADoing').click()
  const panel = page.locator('.update-panel:visible')
  await panel.getByText(/检查更新失败/).waitFor()
  const check = panel.getByRole('button', { name: '检查更新' })
  await check.click()
  await panel.getByText('已是最新版本').waitFor()
  assert.equal(await panel.getByText('一键更新').count(), 0)
  await check.click()
  await panel.getByText('更新说明示例').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('aside .version').filter({ hasText: '9.1.0' }).waitFor()
  await page.locator('[data-preferences]').click()
  await page.getByRole('tab', { name: '关于 ADoing' }).click()
  assert.deepEqual(await page.evaluate(() => window.installs), [])
  await panel.getByRole('button', { name: '一键更新' }).click()
  await page.getByText('50%').waitFor()
  assert.deepEqual(await page.evaluate(() => window.installs), ['9.1.0'])
  await page.evaluate(() => window.finish())
  await panel.getByText(/签名校验失败/).waitFor()
  assert(await check.isEnabled())
  console.log('PASS update checks, shared About state, user-triggered download, progress and retry')
} finally {
  await browser?.close()
  await server.close()
}
