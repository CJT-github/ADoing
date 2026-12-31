import { spawn, execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const windows = process.platform === 'win32'
export function cli() {
  const js = join(
    process.env.APPDATA || '',
    'npm',
    'node_modules',
    '@openai',
    'codex',
    'bin',
    'codex.js',
  )
  if (windows && existsSync(js)) return [process.execPath, js]
  return [windows ? 'codex.exe' : 'codex']
}

function launch(cwd, command, input, signal, report, json) {
  return new Promise((resolve, reject) => {
    const [exe, ...args] = command
    const child = spawn(exe, args, {
      cwd,
      windowsHide: true,
      windowsVerbatimArguments: windows && !json,
      detached: !windows,
      stdio: 'pipe',
    })
    let answer = '',
      errors = '',
      logs = '',
      tokens = 0
    const stop = () => {
      if (!child.pid || child.exitCode !== null) return
      if (windows) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else
        try {
          process.kill(-child.pid, 'SIGTERM')
        } catch {}
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.stderr.on('data', (b) => {
      errors = (errors + b).slice(-4000)
    })
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      if (!json) {
        logs = (logs + line + '\n').slice(-24000)
        return
      }
      let event
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      if (event.type === 'turn.completed' && event.usage)
        tokens += (event.usage.input_tokens || 0) + (event.usage.output_tokens || 0)
      if (event.type === 'error') errors = String(event.message)
      if (event.type !== 'item.completed') return
      const i = event.item
      if (i.type === 'agent_message') answer = i.text
      if (i.type === 'collab_tool_call') report('协作 · ' + i.tool + ' · ' + i.status)
      if (i.type === 'file_change') report('文件变更 · ' + i.changes.map((x) => x.path).join(' / '))
      if (i.type === 'command_execution') report('运行命令 · 返回码 ' + i.exit_code)
    })
    child.once('error', reject)
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) return reject(signal.reason)
      if (code !== 0) return reject(new Error('退出码 ' + code + '\n' + (logs + errors).slice(-4000)))
      if (json && !answer) return reject(new Error('没有收到模型答复，请检查 Codex 登录状态'))
      resolve({ text: json ? answer : logs + errors || '命令通过', tokens })
    })
  })
}

export function run({ cwd, role, model, prompt, signal, report, command, team }) {
  if (role === 'check') {
    const cmd = windows
      ? [process.env.ComSpec || 'cmd.exe', '/d', '/s', '/c', '"' + command + '"']
      : ['/bin/sh', '-c', command]
    return launch(cwd, cmd, '', signal, report, false)
  }
  const args = [
    ...cli(),
    'exec',
    '--ephemeral',
    '--json',
    team ? '--subagents' : '--no-subagents',
    '--sandbox',
    role === 'build' ? 'workspace-write' : 'read-only',
  ]
  if (model) args.push('--model', model)
  args.push('-')
  return launch(cwd, args, prompt, signal, report, true)
}
