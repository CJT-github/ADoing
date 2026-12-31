import { createServer } from 'node:http'
import { readFileSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { studio } from './lib/studio.js'

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
])
export function createApp(dir, runner) {
  const desk = studio(dir, runner)
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    )
    const host = '127.0.0.1:' + server.address().port
    const send = (status, obj) => {
      res.statusCode = status
      res.end(JSON.stringify(obj))
    }
    const origin = req.headers.origin
    if (
      req.headers.host !== host ||
      (origin && origin !== 'http://' + host) ||
      (req.method === 'POST' && (!origin || req.headers['content-type'] !== 'application/json'))
    )
      return send(403, { error: '请求来源无效' })
    try {
      if (req.method === 'GET' && assets.has(req.url)) {
        const [file, type] = assets.get(req.url)
        const body = readFileSync(new URL('./web/' + file, import.meta.url))
        res.setHeader('Content-Type', type + '; charset=utf-8')
        return res.end(body)
      }
      if (req.method === 'GET' && req.url === '/state') return send(200, desk.state)
      if (req.method === 'POST' && req.url === '/action') {
        let body = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          body += chunk
          if (body.length > 200000) throw new Error('请求过长')
        }
        const data = JSON.parse(body)
        return send(200, desk.action(data.op, data))
      }
      send(404, { error: '没有这个地址' })
    } catch (e) {
      send(400, { error: e.message })
    }
  })
  server.on('close', desk.stop)
  return server
}

function reserve(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = join(dir, 'service.pid')
  const claim = () => writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  try {
    claim()
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    const previous = Number(readFileSync(lock, 'utf8'))
    if (!Number.isSafeInteger(previous) || previous <= 0) throw new Error('请检查服务锁文件 ' + lock)
    try {
      process.kill(previous, 0)
      throw new Error('此数据目录已有运行中的 ADoing 服务，进程号 ' + previous)
    } catch (err) {
      if (err.code !== 'ESRCH') throw err
    }
    unlinkSync(lock)
    claim()
  }
  process.once('exit', () => {
    try {
      if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock)
    } catch {}
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.ADOING_PORT || 14770)
  const dir = process.env.ADOING_HOME || join(homedir(), '.adoing')
  reserve(dir)
  const app = createApp(dir)
  app.listen(port, '127.0.0.1', () => console.log('ADoing  http://127.0.0.1:' + port))
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => app.close())
}
