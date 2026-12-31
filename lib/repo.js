import { execFileSync } from 'node:child_process'
import { realpathSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'

export function ensure(ok, reason) {
  if (!ok) throw new Error(reason)
}

export function git(cwd, ...args) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1' }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k]
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', '--no-pager', ...args], {
      cwd,
      env,
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
    }).trimEnd()
  } catch (e) {
    throw new Error(e.stderr?.trim() || e.message)
  }
}

export function inspect(input) {
  const root = realpathSync.native(input)
  ensure(
    realpathSync.native(git(root, 'rev-parse', '--show-toplevel')) === root,
    '请选择 Git 仓库根目录',
  )
  const branch = git(root, 'branch', '--show-current')
  ensure(branch, '请先切换到本地分支')
  try {
    git(root, 'rev-parse', '--verify', 'HEAD')
  } catch {
    throw new Error('请先完成一次 Git 提交')
  }
  return { root, name: basename(root), branch }
}
const head = (cwd) => git(cwd, 'rev-parse', 'HEAD')
const clean = (cwd) => !git(cwd, 'status', '--porcelain', '--untracked-files=all')
const onBranch = (cwd, branch) =>
  ensure(git(cwd, 'branch', '--show-current') === branch, '分支已切换，请切回 ' + branch)

export function checkout(project, dir, id, expected) {
  const info = inspect(project.root)
  const base = head(info.root)
  if (expected) ensure(expected === base, '方案生成后项目版本发生变化，请重新规划')
  ensure(clean(info.root), '主工作区有未提交的改动，请先提交或暂存到 stash')
  const path = join(dir, id)
  const ref = 'adoing/' + id
  git(info.root, 'worktree', 'add', '-b', ref, path, base)
  return { path, ref, branch: info.branch, base }
}

export function validate(t) {
  ensure(t.path && existsSync(join(t.path, '.git')), '任务工作区不存在')
  onBranch(t.path, t.ref)
  git(t.path, 'merge-base', '--is-ancestor', t.base, 'HEAD')
}

export function changes(t) {
  validate(t)
  const summary = git(t.path, 'status', '--short')
  const patch = git(t.path, 'diff', '--no-ext-diff', '--no-textconv', '--stat', '-p', t.base, '--')
  return { summary, patch }
}

export function snapshot(t) {
  validate(t)
  git(t.path, 'add', '-A', '--', '.')
  if (git(t.path, 'diff', '--cached', '--name-only')) {
    git(
      t.path,
      '-c',
      'user.name=ADoing',
      '-c',
      'user.email=local@adoing.invalid',
      'commit',
      '-m',
      t.title,
    )
  }
  const sha = head(t.path)
  ensure(clean(t.path) && git(t.path, 'diff', '--name-only', t.base, sha), '请确认工作区已产生有效改动')
  return sha
}

export function assertReview(t) {
  validate(t)
  ensure(t.sha && head(t.path) === t.sha && clean(t.path), '审查后代码已变动，需重新提交审查')
}

export function integrate(project, t, sha) {
  ensure(sha && sha === t.sha, '当前页面版本已过期，请刷新后重新核对')
  assertReview(t)
  onBranch(project.root, t.branch)
  ensure(clean(project.root), '目标工作区有未提交的修改，已停止合并')
  ensure(head(project.root) === t.base, '目标分支已更新，请先同步并重新审查')
  git(project.root, 'merge', '--ff-only', sha)
  ensure(head(project.root) === sha, '合并版本不一致，请核对目标分支')
}

export function sync(project, t) {
  validate(t)
  onBranch(project.root, t.branch)
  ensure(clean(t.path), '任务区有未提交的改动，请先提交审查')
  const base = head(project.root)
  ensure(t.base !== base, '当前已是最新版本')
  git(project.root, 'merge-base', '--is-ancestor', t.base, base)
  // Compute a merge before touching the worktree. A conflict leaves both branches alone.
  let tree
  try {
    tree = git(t.path, 'merge-tree', '--write-tree', 'HEAD', base)
  } catch {
    throw new Error('无法自动同步，请在任务目录内手动处理分支冲突')
  }
  const sha = git(
    t.path,
    '-c',
    'user.name=ADoing',
    '-c',
    'user.email=local@adoing.invalid',
    'commit-tree',
    tree,
    '-p',
    'HEAD',
    '-p',
    base,
    '-m',
    '同步 ' + t.branch,
  )
  git(t.path, 'merge', '--ff-only', sha)
  return base
}
