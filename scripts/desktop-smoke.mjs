import { chromium } from 'playwright-core'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { createServer as localApi } from 'node:http'

const root = mkdtempSync(join(tmpdir(), 'AD 桌面测试 '))
const app = resolve('src-tauri/target/release/adoing.exe')
const home = join(root, 'data'),
  project = join(root, '文档项目')
mkdirSync(project)
mkdirSync(home)
const git = (...args) => execFileSync('git', args, { cwd: project, windowsHide: true })
git('init', '-b', 'main')
writeFileSync(join(project, 'demo.txt'), 'baseline-qa')
git('add', '.')
git('-c', 'user.name=QA', '-c', 'user.email=qa@localhost', 'commit', '-m', 'start')
const state = join(home, 'workspace.json')
if (!process.env.AD_EMPTY)
  writeFileSync(
    state,
    JSON.stringify({
      projects: [{ name: '文档项目', id: 'sample', branch: 'main', root: project }],
      tasks: [],
      roles: {},
      skills: [],
      memory: '',
      profiles: [],
    }),
  )
const socket = createServer()
await new Promise((ok) => socket.listen(19374, '127.0.0.1', ok))
const port = socket.address().port
await new Promise((ok) => socket.close(ok))
const child = spawn(app, [], {
  env: { ...process.env, ADOING_DESKTOP_HOME: home, WEBVIEW2_USER_DATA_FOLDER: join(root, 'view') },
  windowsHide: true,
})
let browser, page, service
const shot = async (name) => {
  if (process.env.ADOING_SHOTS) {
    await delay(350)
    await page.screenshot({ path: join(process.env.ADOING_SHOTS, name + '.png') })
    const colors = await page.evaluate(() => {
      const found = new Set()
      for (const el of document.querySelectorAll('body *')) {
        if (!el.getClientRects().length) continue
        const s = getComputedStyle(el)
        for (const key of [
          'color',
          'backgroundColor',
          'borderTopColor',
          'fill',
          'stroke',
          'outlineColor',
          'boxShadow',
        ]) {
          for (const [, r, g, b] of s[key].matchAll(/rgba?\((\d+), (\d+), (\d+)/g)) {
            if (r !== g || r !== b) found.add(el.tagName + ' ' + key + ' ' + s[key])
          }
        }
      }
      return [...found]
    })
    if (colors.length) console.warn(name, colors.slice(0, 12))
  }
}
try {
  for (let i = 0; i < 60 && !browser; i++) {
    await delay(250)
    if (child.exitCode !== null) throw new Error('应用异常退出 ' + child.exitCode)
    try {
      browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 1500 })
    } catch {}
  }
  assert(browser, 'WebView2 测试实例无法连接')
  for (let i = 0; i < 30 && !page; i++) {
    page = browser
      .contexts()[0]
      .pages()
      .find((p) => p.url().includes('tauri.localhost'))
    await delay(200)
  }
  assert(page, '未找到桌面工作台')
  page.setDefaultTimeout(7000)
  page.on('pageerror', (e) => console.error(e))
  // First run without a model: the guide opens by itself and "set up later" is remembered.
  await page.locator('[data-onboarding-later]').click({ timeout: 15000 })
  await page.reload()
  await page.locator('aside').waitFor()
  await delay(1500)
  assert.equal(await page.locator('[data-onboarding-later]').count(), 0, '跳过后刷新不再弹出引导')
  const click = async (s) =>
    page
      .getByText(new RegExp('^' + Array.from(s).join('\\s*') + '$'))
      .last()
      .click()
  const fill = async (label, value) =>
    page
      .locator('.field')
      .filter({ has: page.getByText(label, { exact: true }) })
      .last()
      .locator('textarea,input')
      .first()
      .fill(value)
  await page.locator('.brand').waitFor()
  await page.locator('select[data-language]').selectOption('zh')
  await delay(550)
  if (process.env.AD_EMPTY) {
    await page.locator('.hero').waitFor()
    await shot('welcome')
    // Every menu item must respond even before a project exists.
    await click('项目总览')
    await page.getByText(/还没有连接项目/).waitFor()
    for (const name of ['智能对话', '项目演进', '项目文件', '记忆库', '活动记录', '已归档']) {
      await page.locator('aside .nav').filter({ hasText: name }).click()
      await page.locator('.noProject h2').filter({ hasText: name }).waitFor()
    }
    await shot('no-project')
    await page.locator('aside .nav').filter({ hasText: '任务看板' }).click()
    await page.locator('.hero').waitFor()
    console.log('PASS menu items respond without a project')
  } else {
    await click('服务日志')
    await page.locator('pre.serviceLog').filter({ hasText: 'INFO startup' }).waitFor()
    await page.locator('.ant-modal:visible .ant-modal-close').last().click()
    await click('模型与角色')
    await shot('settings')
    service = localApi(async (req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'demo-ai' }] }))
      } else {
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) raw += chunk
        const q = JSON.parse(raw)
        if (
          !q.stream ||
          q.model !== 'demo-ai' ||
          req.url !== '/v1/chat/completions' ||
          req.headers.authorization !== 'Bearer mock-private'
        ) {
          res.writeHead(400)
          res.end()
          return
        }
        const answer =
          q.messages[0].content.includes('原型验证') && q.messages[0].content.includes('回答用户最后的问题')
            ? '界面示例\n| 方案 | 效果 |\n| --- | --- |\n| A | 展开 |\n\n```html\n<details><summary>展开试用</summary>示例内容</details><script>document.title="bad"</script>\n```'
            : q.messages[0].content.includes('baseline-qa')
              ? '- [ ] 核对文件内容'
              : 'OK'
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.end(
          'data: ' +
            JSON.stringify({ choices: [{ delta: { content: answer } }], usage: { total_tokens: 5 } }) +
            '\n\ndata: [DONE]\n\n',
        )
      }
    })
    await new Promise((ok) => service.listen(0, '127.0.0.1', ok))
    if (process.env.AD_CLI) {
      await click('检查本机 Codex')
      await page.getByText(/本机检查完成|检查未通过/).waitFor()
      console.log('CLI diagnostics', await page.getByText(/已登录|未确认登录|未找到 Codex/).count())
    }
    await click('添加模型')
    await fill('名称', '演示模型')
    await fill('API 根地址', 'http://127.0.0.1:' + service.address().port + '/v1/chat/completions')
    await fill('API Key', 'mock-private')
    await click('获取模型列表')
    await page.getByText(/已获取 1 个模型/).waitFor()
    await page.locator('.ant-select').filter({ hasText: '填写服务端模型 ID' }).click()
    await page.getByText('demo-ai', { exact: true }).last().click()
    await page.getByText('使用流式响应（SSE）').click()
    await page.getByText(/原生工具调用/).click()
    await click('测试连接')
    await page.getByText(/连接成功.*5 tokens/).waitFor()
    await shot('model')
    await click('保存配置')
    await page.locator('.ant-select').filter({ hasText: '所有角色使用同一模型' }).click()
    await page.locator('.ant-select-item-option-content').filter({ hasText: '演示模型' }).last().click()
    await click('保存分配')
    await page.getByText('已更新分配').waitFor()
    const saved = JSON.parse(readFileSync(state))
    assert.equal(saved.roles.plan, saved.profiles[0].id)
    assert(!JSON.stringify(saved).includes('mock-private'))
    await page.locator('.preferences .ant-modal-close').click()
    await delay(400)
    await click('长期记忆')
    await fill('全局记忆', '测试数据')
    await click('保存')
    await delay(400)
    assert.equal(JSON.parse(readFileSync(state)).memory, '测试数据')
    await click('新建任务')
    await fill('任务名称', '更新使用说明')
    await fill('需求与验收条件', '示例文件包含新版说明')
    await page.locator('.ant-select').filter({ hasText: '搜索文件名或路径' }).click()
    await page.locator('.ant-select-item-option-content').filter({ hasText: 'demo.txt' }).last().click()
    await page.keyboard.press('Escape')
    await shot('context')
    await page.locator('.ant-modal .ant-btn-primary').click()
    await click('AI 生成方案')
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('textarea')).some((e) => e.value === '- [ ] 核对文件内容'),
      undefined,
      { timeout: 8000 },
    )
    await page.locator('.ant-drawer input[placeholder*="npm test"]').fill('node -v')
    await page
      .getByText(/^模型请求 · /)
      .first()
      .click()
    await page.locator('.auditList article').first().waitFor()
    await shot('requests')
    await page.locator('.ant-modal:visible .ant-modal-close').last().click()
    await click('确认并创建工作区')
    await page.getByText('打开目录').waitFor()
    await page.getByRole('button', { name: '任务标签' }).click()
    const tags = page.locator('.ant-modal:visible').filter({ hasText: '任务标签' })
    await tags.locator('input').fill('验收测试')
    await tags.locator('input').press('Enter')
    await tags.locator('.ant-modal-title').click()
    await tags.locator('.ant-btn-primary').click()
    await page.getByText(/任务标签.*#验收测试/).waitFor()
    const t = JSON.parse(readFileSync(state)).tasks[0]
    assert.equal(t.stage, 'work')
    writeFileSync(join(t.path, 'demo.txt'), 'confirmed')
    await click('差异')
    await page.getByText('+confirmed', { exact: true }).waitFor()
    await shot('diff')
    await click('任务')
    await click('提交审查')
    await page.locator('.ant-modal .ant-btn-primary').last().click()
    await click('运行测试')
    await page.locator('.ant-modal .ant-btn-primary').last().click()
    await page.getByText('✓ 已通过', { exact: false }).first().waitFor()
    await click('核对文件内容')
    await delay(450)
    await shot('review')
    await page.getByText(/^验收历史 · /).click()
    await page
      .locator('.auditList')
      .getByText(/命令测试/)
      .waitFor()
    await page
      .locator('.auditList')
      .getByText(/✓ 核对文件内容/)
      .waitFor()
    await shot('deliveries')
    await page.locator('.ant-modal:visible .ant-modal-close').last().click()
    await page.getByRole('button', { name: '原 TaskLead 对话' }).click()
    await page.locator('.pairSide').waitFor()
    assert(await page.locator('.pairMain').isVisible(), '宽屏证据与对话并排')
    await shot('review-paired')
    await page.keyboard.press('Escape')
    await page.locator('.pairSide').waitFor({ state: 'detached' })
    await page.getByText('批准并合并', { exact: true }).waitFor()
    console.log('PASS review evidence beside the TaskLead conversation, Esc collapses without closing')
    await click('批准并合并')
    await page.locator('.ant-modal .ant-btn-primary').last().click()
    await page.getByText(/^已合入目标分支 · (feat|fix|docs|test|refactor|perf): /).first().waitFor()
    assert.equal(readFileSync(join(project, 'demo.txt'), 'utf8'), 'confirmed')
    assert.match(git('log', '--first-parent', '-1', '--format=%s').toString().trim(), /^(feat|fix|docs|test|refactor|perf): /)
    // A merge alone is not a delivery: the target recheck decides.
    await page.getByText('已合并 · 待复测', { exact: true }).first().waitFor()
    assert.equal(await page.getByText('已验证交付', { exact: true }).count(), 0)
    await click('合并后复测')
    await page.locator('.ant-modal .ant-btn-primary').last().click()
    await page.getByText('已验证交付', { exact: true }).first().waitFor({ timeout: 15000 })
    await page.locator('.ant-drawer-close').click()
    await delay(550)
    await page.locator('.card').filter({ hasText: '更新使用说明' }).getByText('已验证交付').waitFor()
    await shot('board')
    await page.getByRole('button', { name: /^项目消息/ }).click()
    const inbox = page.locator('.ant-drawer').filter({ hasText: '项目消息' })
    await inbox.locator('.inboxRow').filter({ hasText: '合并后复测通过' }).waitFor()
    await inbox.locator('.inboxRow').filter({ hasText: '待验收' }).getByText('已批准').waitFor()
    await shot('messages')
    await inbox.locator('.inboxRow').filter({ hasText: '待验收' }).click()
    await page.locator('.ant-modal:visible').filter({ hasText: '验收历史' }).getByText(/合并 · 成功/).first().waitFor()
    await page.locator('.ant-modal:visible .ant-modal-close').last().click()
    await page.locator('.ant-drawer-close').last().click()
    await delay(450)
    console.log('PASS merged → target recheck → verified delivery, message panel opens the reviewed version')
    await click('项目总览')
    await page.locator('.pgrid button').first().click()
    await click('项目演进')
    await page.locator('.commit').first().waitFor()
    await shot('timeline')
    await click('项目文件')
    await click('demo.txt')
    await page.locator('.source').filter({ hasText: 'confirmed' }).waitFor()
    await shot('files')
    await click('记忆库')
    await click('新建记忆')
    await fill('记忆标题', '说明格式')
    await fill('记忆正文', '保留文档结构')
    await click('保存记忆')
    await page.getByText('记忆已保存').waitFor()
    await shot('memory')
    await click('智能对话')
    await click('新建会话')
    await fill('任务名称', '会话测试')
    await fill('需求与验收条件', '为文档增加索引')
    await page.locator('.ant-modal .ant-btn-primary').click()
    await page
      .locator('.compose input[type=file]')
      .setInputFiles({ name: 'excerpt.txt', mimeType: 'text/plain', buffer: Buffer.from('qa-attachment') })
    await page.locator('.compose').getByText('excerpt.txt').waitFor()
    await page.locator('.compose textarea').fill('baseline-qa')
    await click('发送')
    await page.locator('.transcript section').filter({ hasText: '核对文件内容' }).waitFor()
    await click('excerpt.txt')
    await page.locator('.ant-modal:visible').getByText('qa-attachment').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.ant-modal:visible').waitFor({ state: 'hidden' })
    await page.locator('.compose textarea').fill('原型验证')
    await click('发送')
    await page.locator('iframe[title="原型预览"]').waitFor()
    const frame = page.frameLocator('iframe[title="原型预览"]')
    await frame.getByText('展开试用').click()
    assert.equal(await frame.locator('script').count(), 0)
    await page.locator('.chat-table td').filter({ hasText: '展开' }).waitFor()
    await click('选入提案')
    await shot('prototype')
    await click('放大预览')
    const next = page.context().waitForEvent('page', { timeout: 9500 })
    await click('在新窗口打开')
    const sample = await next
    const independent = sample.frameLocator('iframe[title="独立原型预览"]')
    await independent.getByText('展开试用').click({ timeout: 8000 })
    assert.equal(await independent.locator('script').count(), 0)
    await sample.close()
    await page.keyboard.press('Escape')
    await page.locator('.ant-modal:visible').waitFor({ state: 'hidden' })
    console.log('PASS independent sandboxed prototype')
    await click('生成提案')
    await page.locator('.proposal').waitFor()
    await shot('main')
    await click('核对并建任务')
    await click('保存提案快照')
    await page.getByText(/待确认 · T-/).waitFor()
    await click('提案快照')
    await page.locator('.ant-modal:visible').filter({ hasText: 'tasks.md' }).waitFor()
    await click('tasks.md')
    await page.locator('.ant-modal:visible').filter({ hasText: '1.1 核对文件内容' }).waitFor()
    await shot('snapshot')
    await page.keyboard.press('Escape')
    await page.locator('.ant-modal:visible').waitFor({ state: 'hidden' })
    await click('核对并建任务')
    await page.locator('.ant-modal .ant-btn-primary').click()
    await page.getByText('打开目录').waitFor()
    const tasks = JSON.parse(readFileSync(state)).tasks
    assert.match(tasks[0].prototype, /展开试用/)
    assert.equal(tasks[0].snapshot.id, tasks[1].proposals[0].id)
    assert.equal(tasks[0].id, tasks[0].snapshot.id)
    assert.equal(tasks[0].origin, tasks[1].id)
    assert.equal(tasks[0].stage, 'work')
    await click('调整目标')
    await fill('验收目标', '更新目录与链接')
    await click('确认变更')
    await page.getByText('更新目录与链接', { exact: true }).first().waitFor()
    await page.locator('.ant-drawer-close').click()
    await delay(450)
    await shot('handoff')
    await click('任务看板')
    // A real managed command keeps the task busy while the user deletes it from the detail view.
    const live = JSON.parse(readFileSync(state)).tasks.find((x) => x.title === '会话测试')
    writeFileSync(join(live.path, 'extra.txt'), 'pending')
    const ipc = (data) => page.evaluate((d) => window.__TAURI_INTERNALS__.invoke('request', { data: d }), data)
    const started = join(live.path, '..', 'smoke.started')
    await ipc({
      op: 'submit',
      id: live.id,
      command: `node -e "require('fs').writeFileSync('../smoke.started','1');setTimeout(()=>{},60000)"`,
    })
    await ipc({ op: 'check', id: live.id })
    for (let i = 0; i < 200 && !existsSync(started); i++) await delay(50)
    assert(existsSync(started), '测试命令未启动')
    await page.locator('.card').filter({ hasText: '会话测试' }).click()
    await page.getByText('任务执行中', { exact: true }).waitFor()
    await shot('trash-before')
    await page.getByTitle('移到回收站').click()
    await page.locator('.ant-popconfirm').getByText(/确认停止后才移入回收站/).waitFor()
    await page.locator('.ant-popconfirm .ant-btn-primary').click()
    await page.getByText('已移入回收站，可在设置中恢复').waitFor()
    await page.locator('.ant-drawer').waitFor({ state: 'hidden' })
    await shot('trash-moved')
    assert.equal(await page.locator('.card').filter({ hasText: '会话测试' }).count(), 0)
    const removed = JSON.parse(readFileSync(state)).tasks.find((x) => x.id === live.id)
    assert(removed.deleted && removed.paused && !removed.busy && removed.trashInfo.status === 'running')
    await click('项目设置')
    await page.locator('[data-category="回收站"]').click()
    const row = page.locator('.recycled').filter({ hasText: live.id })
    await row.getByText(/原状态 · 执行中/).waitFor()
    await row.getByText('查看详情', { exact: true }).click()
    await page.getByText('回收站中的任务', { exact: true }).waitFor()
    assert.equal(await page.locator('.ant-drawer').last().getByText('继续执行', { exact: true }).count(), 0)
    await shot('trash-detail')
    assert(JSON.parse(readFileSync(state)).tasks.find((x) => x.id === live.id).deleted, '查看不应恢复任务')
    await page.locator('.ant-drawer-close').last().click()
    await row.getByText('恢复任务', { exact: true }).click()
    await page.getByText('任务已恢复').waitFor()
    await page.locator('.preferences .ant-modal-close').click()
    await delay(400)
    const restored = JSON.parse(readFileSync(state)).tasks.find((x) => x.id === live.id)
    assert(!restored.deleted && restored.paused && !restored.busy && !restored.preview)
    await page.locator('.card').filter({ hasText: '会话测试' }).getByText('已暂停').waitFor()
    await shot('trash-restored')
    console.log('PASS running task stopped, recycled, read-only detail and restored paused')
    const endpoint = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('open_browser', { open: false }),
    )
    const origin = new URL(endpoint).origin
    const request = (token, from) =>
      fetch(origin + '/request', {
        method: 'POST',
        headers: { Origin: from, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'state' }),
      })
    const token = new URL(endpoint).hash.slice(1)
    assert.equal((await request('wrong', origin)).status, 403)
    assert.equal((await request(token, 'https://invalid.example')).status, 403)
    assert.equal((await (await request(token, origin)).json()).value.tasks[0].goal, '更新目录与链接')
    const edge = await chromium.launch({ channel: 'msedge', headless: true })
    try {
      const tab = await edge.newPage()
      await tab.addInitScript(() => localStorage.setItem('adoing.language', 'zh'))
      await tab.goto(endpoint)
      await tab.locator('.card').filter({ hasText: '会话测试' }).waitFor({ timeout: 7500 })
      await tab.reload()
      await tab.locator('.card').filter({ hasText: '会话测试' }).getByText('已暂停').waitFor({ timeout: 7500 })
      console.log('PASS restored paused task after independent browser reload')
      await tab.getByText('项目设置', { exact: true }).click()
      await tab.getByText('任务执行记录', { exact: true }).click()
      const exportDialog = tab.locator('.preferences [role=tabpanel]:visible')
      await exportDialog.locator('input[type=text]').fill(tasks[0].id)
      await exportDialog.getByText('仅选当前结果').click()
      await exportDialog.getByText(/包含附件/).click()
      const received = tab.waitForEvent('download', { timeout: 8000 })
      await exportDialog.getByText(/导出 ZIP/).click()
      const file = await received
      const dest = join(root, 'records.zip')
      await file.saveAs(dest)
      execFileSync(
        'python',
        [
          '-c',
          `import sys,zipfile,json
with zipfile.ZipFile(sys.argv[1]) as z:
 assert not z.testzip() and all(name.startswith(sys.argv[2]+'/') for name in z.namelist())
 assert sys.argv[2]+'/artifacts/tasks.md' in z.namelist()
 doc=z.read(sys.argv[2]+'/prototypes/1/index.html')
 assert b'Content-Security-Policy' in doc and b'<script' not in doc
 for name in ['task','messages','monitor']:
  body=z.read(sys.argv[2]+'/'+name+'.json')
  assert b'mock-private' not in body
  json.loads(body)`,
          dest,
          tasks[0].id,
        ],
        { windowsHide: true },
      )
      console.log('PASS scoped task ZIP and all JSON files')
      await tab.keyboard.press('Escape')
      await tab.locator('.preferences').waitFor({state:'hidden'})
      await tab.getByText('智能对话', { exact: true }).click()
      await tab.getByText('已建立任务 · 会话测试', { exact: true }).waitFor({ timeout: 5000 })
      const box = tab.locator('.compose textarea')
      await box.fill('temporary draft 试验')
      await tab.locator('[data-language]').selectOption('en')
      await tab.getByText('Explore scope', { exact: true }).waitFor({ timeout: 4000 })
      assert.equal(await box.inputValue(), 'temporary draft 试验')
      await tab.getByText('Task board', { exact: true }).click()
      await tab.locator('.board').waitFor({ timeout: 4000 })
      await tab.getByText('Main chat', { exact: true }).click()
      assert.equal(await box.inputValue(), 'temporary draft 试验')
      if (process.env.ADOING_SHOTS)
        await tab.screenshot({ path: join(process.env.ADOING_SHOTS, 'english.png') })
      await tab.locator('[data-language]').selectOption('zh')
      await box.fill('')
      console.log('PASS language switching with draft and navigation')
      await tab.setViewportSize({ width: 360, height: 800 })
      await tab.locator('.compose textarea').waitFor()
      for (const selector of ['.thread', '.compose', '.dialogues']) {
        const box = await tab.locator(selector).first().boundingBox()
        assert(box.x >= 0 && box.x + box.width <= 361, selector + ' exceeds narrow viewport')
      }
      if (process.env.ADOING_SHOTS)
        await tab.screenshot({ path: join(process.env.ADOING_SHOTS, 'mobile.png') })
      await tab.getByText('全部会话', { exact: true }).click()
      await tab.getByText('新建会话', { exact: true }).waitFor()
      await tab.getByText('项目文件', { exact: true }).click()
      const search = tab.getByPlaceholder('按路径查找')
      await search.fill('demo.txt')
      await tab.locator('.ant-tree').getByText('demo.txt', { exact: true }).waitFor()
      await search.press('ArrowDown')
      await search.press('Enter')
      await tab.locator('.files .source').waitFor()
      await tab.getByText('返回目录', { exact: true }).click()
      await search.waitFor()
      console.log('PASS narrow chat and keyboard file picker')
      console.log('PASS shared Edge workspace, Main proposal, goal revision, origin and access checks')
    } finally {
      await edge.close()
    }
    await page.getByTitle('关于 ADoing').click()
    await page.locator('.ant-modal:visible').filter({ hasText: '工作台版本' }).waitFor()
    await page.locator('.ant-modal:visible .ant-modal-close').last().click()
  }
  console.log(
    'PASS Windows WebView2',
    process.env.AD_EMPTY
      ? 'welcome'
      : 'model discovery, streaming, roles, context, AI plan, memory, Git worktree, changes, test, checklist, approval, merge',
  )
} catch (e) {
  if (page) {
    console.error((await page.locator('body').innerText()).slice(-1100))
    await shot('error')
  }
  throw e
} finally {
  service?.close()
  await browser?.close()
  if (child.exitCode === null) child.kill()
  await delay(2800)
  try {
    rmSync(root, { force: true, recursive: true, maxRetries: 8 })
  } catch {
    console.warn('临时文件仍在使用', root)
  }
}
