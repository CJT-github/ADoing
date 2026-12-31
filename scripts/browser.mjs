import { createApp } from '../server.js'
import { git } from '../lib/repo.js'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const root = mkdtempSync(join(tmpdir(), 'AD-浏览器测试 '))
const data = mkdtempSync(join(tmpdir(), 'AD-数据 '))
const app = createApp(data)
const browser = await chromium.launch({ headless: true })
try {
  git(root, 'init', '-b', 'main')
  writeFileSync(join(root, 'demo.txt'), 'original')
  git(root, 'add', '.')
  git(root, '-c', 'user.name=QA', '-c', 'user.email=qa@local', 'commit', '-m', 'start')
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok))
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } })
  page.setDefaultTimeout(6500)
  const url = 'http://127.0.0.1:' + app.address().port
  page.on('pageerror', (e) => console.error(e.message))
  page.on('dialog', (d) => d.accept())
  const button = async (name) => page.getByRole('button', { name, exact: true }).last().click()
  const field = async (k, v) => page.locator('[name="' + k + '"]').fill(v)
  const shot = async (name) =>
    process.env.ADOING_SHOTS && page.screenshot({ path: join(process.env.ADOING_SHOTS, name + '.png') })
  const check = async () => assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  try {
    await page.goto(url)
    await page.waitForSelector('.intro')
    await shot('intro')
    await page.setViewportSize({ width: 390, height: 844 })
    await check()
    await shot('mobile')
    await button('＋　连接本地项目')
    await field('root', root)
    await button('连接项目')
    await button('项目说明')
    await field('notes', '导出使用 UTF-8')
    await button('保存')
    await page.waitForSelector('dialog', { state: 'hidden' })
    await button('项目说明')
    assert.equal(await page.locator('[name="notes"]').inputValue(), '导出使用 UTF-8')
    await button('取消')
    await button('＋ 新建任务')
    await field('title', '导出项目记录')
    await field('goal', '在详情页提供可读的任务记录')
    await button('创建任务')
    await field('plan', '- [ ] 添加纯文本导出，手动验证内容')
    await field('command', 'node -e "process.exit(0)"')
    await button('确认方案并创建工作区')
    await page.waitForSelector('code')
    const work = await page.locator('code').first().innerText()
    writeFileSync(join(work, 'demo.txt'), 'updated')
    await button('代码差异')
    await page.getByText('+updated', { exact: false }).first().waitFor()
    await button('概览')
    await button('提交审查')
    await button('运行测试')
    await page.getByText('✓ 已通过', { exact: false }).first().waitFor()
    await check()
    await page.locator('.step').first().click()
    await page.getByText('☑　添加纯文本导出，手动验证内容', { exact: true }).waitFor()
    await button('批准并合并')
    await page.locator('.done .card').waitFor({ state: 'attached' })
    assert.equal(readFileSync(join(root, 'demo.txt'), 'utf8'), 'updated')
    await button('×')
    await page.setViewportSize({ width: 1360, height: 860 })
    await shot('board')
    console.log('PASS browser • connect, task, workspace, diff, review, check, merge')
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(-1100))
    throw e
  }
} finally {
  await browser.close()
  app.close()
  for (const dir of [root, data]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
