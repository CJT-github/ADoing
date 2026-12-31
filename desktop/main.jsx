import { ServiceLogs, About } from './observability'
import enUS from 'antd/locale/en_US'
import { tr, Language, useLanguage, language } from './language'
import { SampleWindow } from './prototype'
import { readAttachments } from './interaction'
import React, { useState, useEffect, useRef, useContext, createContext } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ConfigProvider,
  App as AntApp,
  Button,
  Input,
  Modal,
  Tag,
  Select,
  Space,
  Progress,
  Alert,
} from 'antd'
import zhCN from 'antd/locale/zh_CN'
import {
  AppstoreOutlined,
  PlusOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  DeploymentUnitOutlined,
  BranchesOutlined,
  SettingOutlined,
  ThunderboltOutlined,
  ReadOutlined,
  CodeOutlined,
  SearchOutlined,
  ArrowRightOutlined,
  InboxOutlined,
  CheckCircleOutlined,
  LoadingOutlined,
  RightOutlined,
  ExportOutlined,
  FileTextOutlined,
  PlayCircleOutlined,
  ClockCircleOutlined,
  AuditOutlined,
  ExclamationCircleOutlined,
  RobotOutlined,
  CopyOutlined,
} from '@ant-design/icons'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { Memory, Files, Timeline } from './resources'
import { Conversations, Overview } from './conversations'
import { alertsFor, notice, notificationSound, target, mainAlerts } from './notifications'
import { Panel } from './settings'
import { UpdateProgress, useUpdates } from './updates'
import { Task } from './task'
import { Bell } from './messages'
import { Onboarding } from './onboarding'
import {
  Context,
  native,
  api,
  when,
  stages,
  roles,
  Log,
  Field,
  DeliveryTag,
  keepFiles,
  filesIn,
  dropFiles,
  openTab,
  elapsedOf,
  duration,
  useClock,
  deliveredAt,
  LiveLine,
} from './shared'
import logo from './logo.svg'
import './style.css'
import './workspace.css'

const stageIcons = {
  draft: <ClockCircleOutlined />,
  work: <PlayCircleOutlined />,
  review: <AuditOutlined />,
  done: <CheckCircleOutlined />,
}

function Welcome({ connect, openPanel }) {
  return (
    <div className="welcome">
      <div className="hero">
        <div className="copy">
          <div className="eyebrow">
            <i /> LOCAL WORKSPACE
          </div>
          <h1>{tr('连接你的第一个项目')}</h1>
          <p>
            {tr('从本地 Git 仓库开始。每项任务都在独立分支开发，')}
            <br />
            {tr('你可以随时查看进度、核对差异并决定何时合并。')}
          </p>
          <Space size={12}>
            <Button type="primary" size="large" onClick={connect} icon={<FolderOpenOutlined />}>
              {tr('选择项目目录')}
            </Button>
            <Button size="large" onClick={() => openPanel('模型与角色')}>
              {tr('配置模型')}
            </Button>
          </Space>
        </div>
        <svg viewBox="0 0 460 310" aria-hidden="true">
          <defs>
            <pattern id="dots" width="17" height="17" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1.1" fill="#adadad" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#dots)" opacity=".55" />
          <g fill="none" stroke="#151515" strokeWidth="3.2" strokeLinecap="round">
            <path d="M20 212H440" strokeDasharray="4 8" />
            <path d="M50 212H385M105 212C143 212 135 87 174 87H272C326 87 296 212 360 212" />
            <path d="M169 87C213 87 173 152 224 152H264C297 152 303 189 324 193" stroke="#797979" />
          </g>
          {[
            [50, 212],
            [105, 212],
            [174, 87],
            [272, 87],
            [224, 152],
            [264, 152],
            [212, 212],
          ].map(([x, y]) => (
            <circle key={x + '-' + y} cx={x} cy={y} r="9" strokeWidth="3" stroke="#151515" fill="#fff" />
          ))}
          <rect x="328" y="181" width="61" height="61" rx="19" fill="#101010" />
          <path d="m345 211 10 10 18-20" stroke="#ffffff" strokeWidth="5" fill="none" strokeLinecap="round" />
          <g transform="translate(184,26)">
            <rect width="81" height="36" rx="9" fill="#ffffff" stroke="#151515" />
            <text x="40" y="24" textAnchor="middle" fill="#111111" fontFamily="Consolas" fontSize="15">
              + feat
            </text>
          </g>
        </svg>
      </div>
      <div className="sectiontitle">{tr('工作流程')}</div>
      <div className="guides">
        {[
          [<FileTextOutlined />, tr('规划需求'), tr('讨论目标，生成方案和验收清单。')],
          [<BranchesOutlined />, tr('并行开发'), tr('按依赖分工，在独立工作区实施。')],
          [<CheckCircleOutlined />, tr('验证交付'), tr('运行测试、检查页面、审核提交。')],
        ].map(([icon, label, desc], i) => (
          <div key={label}>
            <div className="num">
              {icon}
              <span>0{i + 1}</span>
            </div>
            <h3>{label}</h3>
            <p>{desc}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
// Project pages need a connected repository; say so instead of leaving the click without effect.
function NoProject({ page, connect }) {
  return (
    <div className="centered noProject">
      <h2>{tr(page)}</h2>
      <p className="muted">{tr('此页面显示具体项目的内容。请先连接一个已完成首次提交的本地 Git 仓库。')}</p>
      <Button type="primary" icon={<FolderOpenOutlined />} onClick={connect}>
        {tr('选择项目目录')}
      </Button>
    </div>
  )
}
function Shell() {
  const updates = useUpdates()
  const [current, pick] = useState('')
  const [spotlight, point] = useState(null)
  const openChat = (id, message) => {
    view('智能对话')
    pick(id)
    point(message ? { id, message } : null)
  }
  const [tabs, tabList] = useState(() => JSON.parse(localStorage.getItem('project-tabs') || '[]'))
  const [state, set] = useState({ projects: [], tasks: [], profiles: [], skills: [], roles: {} }),
    [pid, setPid] = useState(localStorage.project || ''),
    [active, select] = useState(''),
    [focus, locate] = useState(null),
    [page, view] = useState('任务看板'),
    [panel, openPanel] = useState(''),
    [switching, switcher] = useState(false),
    [q, search] = useState(''),
    [tag, pickTag] = useState(''),
    [older, unfold] = useState(false),
    [history, graph] = useState(''),
    [form, edit] = useState({}),
    [pending, wait] = useState(false)
  const { message, modal } = AntApp.useApp()
  const project = state.projects.find((p) => p.id === pid) || state.projects[0]
  const task = state.tasks.find((t) => t.id === active && t.pid === project?.id && !t.deleted)
  const records = state.tasks.filter((t) => t.pid === project?.id && !t.deleted)
  const items = records.filter((t) => !t.main)
  const [offline, markOffline] = useState(false)
  const [loaded, markLoaded] = useState(false)
  const liveWorkers = items.flatMap((t) => (t.busy ? (t.workers?.active || []).map((i) => ({ t, i })) : []))
  const isMain = page === '智能对话'
  const opened = state.projects.filter((p) => tabs.includes(p.id) || p.id === project?.id)
  const old = useRef(new Map())
  const openAlert = useRef(null)
  const alerts = useRef(null)
  const sound = useRef(null)
  const displayed = useRef(new Map())
  const seenAlerts = useRef(new Set())
  const targets = useRef(new Map())
  const [enabled, enable] = useState(() => localStorage.alerts === 'granted')
  const [preparing, prepare] = useState(false)
  openAlert.current = (event) => {
    const aim = targets.current.get(event.token)
    const record = aim && old.current.get(aim.id)
    if (record && !record.deleted) {
      const jump = () => {
        if (record.pid !== project?.id) enter(record.pid)
        if (record.main) {
          openChat(record.id, aim.message)
        } else {
          view('任务看板')
          select(record.id)
          locate(aim.submission ? { task: record.id, submission: aim.submission, nonce: Date.now() } : null)
        }
      }
      if (record.pid === project?.id) jump()
      else leave(jump, record.pid)
    } else if (aim) message.warning(tr('原任务已移入回收站或已删除'))
  }
  useEffect(() => {
    sound.current = notificationSound()
    alerts.current = alertsFor(
      (event) => {
        if (event.type === 'adoing-click') {
          openAlert.current?.(event)
        }
        if (event.type === 'adoing-permission') {
          localStorage.alerts = event.value
          enable(event.value === 'granted')
          message.info(event.value === 'granted' ? tr('任务提醒已开启') : tr('未获得系统通知权限'))
        }
      },
      modal,
      () => language() === 'en',
    )
    return () => {
      alerts.current.dispose()
      sound.current.dispose()
    }
  }, [])
  async function toggleAlerts() {
    if (enabled) {
      localStorage.alerts = 'off'
      enable(false)
      sound.current.dispose()
      message.info(tr('已关闭任务提醒'))
      return
    }
    prepare(true)
    try {
      const test = sound.current.play()
      await alerts.current.receive({ type: 'adoing-permission', request: true, token: 'settings' })
      if (!(await Promise.race([test, new Promise((resolve) => setTimeout(() => resolve(false), 1500))])))
        message.info(tr('无法播放提示音'))
    } finally {
      prepare(false)
    }
  }
  useEffect(() => {
    const active = new Set()
    for (const t of state.tasks) {
      const before = old.current.has(t.id)
      old.current.set(t.id, t)
      for (const info of [notice(t), ...mainAlerts(t)]) {
        if (!info) continue
        const unique = t.id + '|' + info.key
        const known = seenAlerts.current.has(unique)
        seenAlerts.current.add(unique)
        if (!enabled || t.pid !== project?.id || project.stopped) continue
        active.add(t.id)
        if (!before || known) continue
        // One notification per message; an older one keeps opening its own version.
        const token = t.id + '|' + info.key
        targets.current.set(token, target(t, info))
        displayed.current.set(t.id, [...(displayed.current.get(t.id) || []), token])
        sound.current.play()
        alerts.current.receive({
          type: 'adoing-alert',
          token,
          tag: token,
          title: t.title,
          body: tr(info.title) + (t.sha ? ' · ' + t.sha.slice(0, 10) : ''),
        })
      }
    }
    for (const [id, tokens] of displayed.current) {
      if (!active.has(id)) {
        for (const token of tokens) alerts.current.receive({ type: 'adoing-close', token })
        displayed.current.delete(id)
      }
    }
    for (const id of old.current.keys())
      if (!state.tasks.some((t) => t.id === id)) {
        old.current.delete(id)
        for (const key of seenAlerts.current) if (key.startsWith(id + '|')) seenAlerts.current.delete(key)
      }
  }, [state, enabled, project?.id])
  const tabSave = (ids) => {
    tabList(ids)
    localStorage.setItem('project-tabs', JSON.stringify(ids))
  }
  function closeTab(id) {
    if (id === project.id && filesIn(id)) return leave(() => closeTab(id))
    const keep = opened.filter((p) => p.id !== id).map((p) => p.id)
    tabSave(keep)
    if (id === project.id && keep.length) {
      setPid(keep[0])
      localStorage.project = keep[0]
      view('任务看板')
      select('')
    }
  }
  // Title, full ID or any tag text, case-insensitive; a clicked tag must match exactly.
  const needle = q.trim().toLowerCase()
  const hits = (t) =>
    !needle || [t.title, t.id, ...(t.tags || [])].some((v) => String(v).toLowerCase().includes(needle))
  const filtering = !!needle || !!tag
  const visible = items
    .filter((t) => !!t.archived === (page === '已归档'))
    .filter((t) => hits(t) && (!tag || (t.tags || []).includes(tag)))
  const searchBox = useRef(null)
  useEffect(() => {
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchBox.current?.focus()
      }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])
  const clock = useClock(items.some((t) => t.runningSince))
  const serial = useRef(0)
  const reload = async () => {
    const seq = ++serial.current
    try {
      const next = await api('state')
      if (seq === serial.current) {
        set(next)
        markLoaded(true)
        markOffline(false)
      }
    } catch (e) {
      if (seq === serial.current) markOffline(true)
      throw e
    }
  }
  const error = (e) => message.error(String(e.message || e).slice(0, 1200), 6)
  const run = async (op, data = {}, success) => {
    try {
      const result = await api(op, data)
      await reload()
      if (success) message.success(success)
      return result ?? true
    } catch (e) {
      error(e)
      // A refused request often means the data moved on; show the current saved state.
      reload().catch(() => {})
      return false
    }
  }
  const drafts = useRef(new Map())
  const [reading, setReading] = useState(false)
  const [catalog, setCatalog] = useState([])
  const draftToken = useRef(0)
  function newDraft() {
    const token = ++draftToken.current
    const saved = drafts.current.get(project.id + page) || {}
    edit({ ...saved, preset: state.presets?.some((p) => p.id === saved.preset) ? saved.preset : '' })
    setCatalog([])
    openPanel('新建任务')
    api('contextFiles', { pid: project.id })
      .then((items) => {
        if (token === draftToken.current) setCatalog(items.map((value) => ({ value, label: value })))
      })
      .catch(error)
  }
  function closeDraft() {
    if (pending) return
    const { title, goal, preset } = form
    drafts.current.set(project.id + page, { title, goal, preset })
    draftToken.current++
    setReading(false)
    edit({})
    openPanel('')
  }
  // Leaving the project in this page may lose unsent files of any of its conversations.
  const leave = (go, target) => {
    const count = project?.id ? filesIn(project.id) : 0
    if (!count) return go()
    const dialog = modal.confirm({
      title: tr('有未发送的附件'),
      content: `${count} ${tr('份附件尚未发送，离开当前项目后可能丢失。文字草稿和引用会保留。')}`,
      okText: tr('仍然离开'),
      cancelText: tr('留在此项目'),
      footer: (_, { OkBtn, CancelBtn }) => (
        <>
          {!native && target && (
            <Button
              data-open-tab=""
              onClick={() => {
                dialog.destroy()
                openTab(target)
              }}
            >
              {tr('在新标签页打开')}
            </Button>
          )}
          <CancelBtn />
          <OkBtn />
        </>
      ),
      onOk: () => {
        dropFiles(project.id)
        go()
      },
    })
  }
  const choose = (id) => (id === project?.id ? enter(id) : leave(() => enter(id), id))
  const enter = (id) => {
    tabSave([...new Set([...opened.map((p) => p.id), id])])
    select('')
    localStorage.project = id
    setPid(id)
    view('任务看板')
    search('')
  }
  useEffect(() => {
    reload().catch(error)
  }, [])
  useEffect(
    () => keepFiles('new-task', project?.id, panel === '新建任务' ? form : null),
    [form, panel, project?.id],
  )
  const running = state.tasks.some((t) => t.busy || t.preview) || state.projects.some((p) => p.stopping)
  useEffect(() => {
    let stopped = false
    const delay = running ? 650 : 4200
    const poll = async () => {
      if (running || document.visibilityState === 'visible') await reload().catch(() => {})
      if (!stopped) n = setTimeout(poll, delay)
    }
    let n = setTimeout(poll, delay)
    return () => {
      stopped = true
      clearTimeout(n)
    }
  }, [running])
  useEffect(() => {
    let valid = true
    if (page !== '项目演进' || !project) {
      graph('')
      return
    }
    const id = project.id
    graph((h) => (h?.pid === id ? h : ''))
    api('history', { pid: id })
      .then((h) => {
        if (valid) graph(h)
      })
      .catch((e) => {
        if (valid) {
          graph({ pid: id, failed: true })
          error(e)
        }
      })
    return () => {
      valid = false
    }
  }, [project?.id, page, items.map((t) => [t.id, t.ref, t.sha, t.merged, t.stage].join(':')).join('|')])
  const connect = async () => {
    try {
      const root = !native
        ? window.prompt(tr('输入 Git 仓库根目录的绝对路径'))
        : await open({
            directory: true,
            multiple: false,
            title: tr('选择已完成首次提交的 Git 仓库'),
          })
      if (root) {
        const p = await run('register', { root })
        if (p) choose(p.id)
      }
    } catch (e) {
      error(e)
    }
  }
  const create = async () => {
    wait(true)
    try {
      const t = await run(isMain ? 'conversation' : 'create', { pid: project.id, ...form })
      if (t) {
        drafts.current.delete(project.id + page)
        draftToken.current++
        if (isMain) pick(t.id)
        else {
          select(t.id)
          view('任务看板')
        }
        openPanel('')
        edit({})
      }
    } finally {
      wait(false)
    }
  }
  const home = !project || page === '项目总览'
  const actions = {
    updates,
    state,
    project,
    task,
    spotlight,
    point,
    locate,
    run,
    error,
    message,
    modal,
    openPanel,
    reload,
    home,
    offline,
    enabled,
    preparing,
    toggleAlerts,
  }
  const nav = (name, icon, settings = false) => (
    <button
      key={name}
      className={'nav ' + (page === name ? 'on' : '')}
      onClick={() =>
        settings ? openPanel(name) : name === '项目总览' ? leave(() => view(name)) : view(name)
      }
    >
      {icon}
      {tr(name)}
    </button>
  )
  const newTask = (
    <Button type="primary" icon={<PlusOutlined />} onClick={newDraft}>
      {tr('新建任务')}
    </Button>
  )
  return (
    <Context.Provider value={actions}>
      {updates.progress && <UpdateProgress {...updates} />}
      <Onboarding loaded={loaded} />
      <div className="shell">
        <aside>
          <div className="brand">
            <img src={logo} />
            ADoing
          </div>
          {nav('项目总览', <FolderOpenOutlined />)}
          {nav('智能对话', <RobotOutlined />)}
          {nav('任务看板', <AppstoreOutlined />)}
          {nav('项目演进', <DeploymentUnitOutlined />)}
          {nav('项目文件', <FileTextOutlined />)}
          {nav('记忆库', <ReadOutlined />)}
          {nav('活动记录', <HistoryOutlined />)}
          {nav('已归档', <InboxOutlined />)}
          <div className="overline">
            {tr('项目')} <span>{state.projects.length}</span>
            <button onClick={connect} title={tr('连接仓库')}>
              <PlusOutlined />
            </button>
          </div>
          <div className="projects">
            {state.projects.map((p) => (
              <button
                title={p.root}
                className={'proj ' + (project.id === p.id ? 'here' : '')}
                key={p.id}
                onClick={() => choose(p.id)}
              >
                <i />
                {p.name}
              </button>
            ))}
            {!project && (
              <button className="dashed" onClick={connect}>
                {tr('＋ 添加本地项目')}
              </button>
            )}
          </div>
          <div className="bottom">
            {native && (
              <button className="nav" onClick={() => invoke('open_browser', { open: true }).catch(error)}>
                <ExportOutlined />
                {tr('浏览器打开')}
              </button>
            )}
            {nav('模型与角色', <RobotOutlined />, true)}
            {nav('技能库', <ThunderboltOutlined />, true)}
            {nav('长期记忆', <ReadOutlined />, true)}
            <ServiceLogs />
            <Language />
            <About logo={logo} />
          </div>
        </aside>
        <main>
          {state.gitProblem && (
            <Alert type="error" showIcon banner data-git-problem="" title={state.gitProblem} />
          )}
          <header>
            {!home && (
              <Button
                data-switcher=""
                title={tr('项目控制面板')}
                aria-label={tr('项目控制面板')}
                icon={<FolderOpenOutlined />}
                onClick={() => switcher(true)}
              />
            )}
            <div className="projecttabs">
              {opened.map((p) => (
                <div className={p.id === project.id ? 'tabActive' : ''} key={p.id}>
                  <button onClick={() => choose(p.id)} title={p.root}>
                    {p.name}
                  </button>
                  {opened.length > 1 && (
                    <button aria-label={tr('关闭标签') + ' ' + p.name} onClick={() => closeTab(p.id)}>
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="spacer" />
            {project && (
              <Bell
                open={(id, submission, message) => {
                  const record = state.tasks.find((t) => t.id === id)
                  if (record?.main) {
                    openChat(id, message)
                    return
                  }
                  view('任务看板')
                  select(id)
                  locate(submission ? { task: id, submission, nonce: Date.now() } : null)
                }}
              />
            )}
            <Button
              type="text"
              loading={preparing}
              aria-pressed={enabled}
              title={tr('任务提醒')}
              onClick={toggleAlerts}
            >
              {enabled ? '✓ ' : ''}
              {tr('任务提醒')}
            </Button>
            <Button
              data-preferences=""
              icon={<SettingOutlined />}
              type="text"
              title={tr(home ? '全局设置' : '项目设置')}
              aria-label={tr(home ? '全局设置' : '项目设置')}
              onClick={(event) => {
                event.currentTarget.focus()
                openPanel(home ? '全局设置' : '项目设置')
              }}
            >
              <span className="gear-label">{tr(home ? '全局设置' : '项目设置')}</span>
            </Button>
            {project && (
              <>
                <Button onClick={connect} icon={<FolderOpenOutlined />}>
                  {tr('添加项目')}
                </Button>
              </>
            )}
          </header>
          <div className={isMain ? 'canvas dialogCanvas' : 'canvas'}>
            {page === '项目总览' ? (
              <Overview choose={choose} connect={connect} />
            ) : !project ? (
              page === '任务看板' ? (
                <Welcome connect={connect} openPanel={openPanel} />
              ) : (
                <NoProject page={page} connect={connect} />
              )
            ) : project.stopped ? (
              <div className="centered">
                {project.stopping ? (
                  <Space data-project-stopping="">
                    {tr('项目正在停止，等待会话、任务、命令和预览收尾…')}
                  </Space>
                ) : (
                  <Space>
                    {tr('项目已停止')}
                    <Button
                      type="primary"
                      onClick={() => run('switchProject', { pid: project.id, stopped: false })}
                    >
                      {tr('启动项目')}
                    </Button>
                  </Space>
                )}
              </div>
            ) : page === '项目文件' ? (
              <Files key={project.id} />
            ) : page === '记忆库' ? (
              <Memory key={project.id} />
            ) : isMain ? (
              <Conversations
                key={project.id}
                current={current}
                pick={pick}
                start={newDraft}
                select={select}
              />
            ) : (
              <>
                <div className="row">
                  <div>
                    <h2>{tr(page)}</h2>
                    <span className="muted">{project.root}</span>
                  </div>
                  <div className="spacer" />
                  {['任务看板', '已归档'].includes(page) && (
                    <>
                      <Input
                        ref={searchBox}
                        allowClear
                        data-board-search=""
                        value={q}
                        onChange={(e) => search(e.target.value)}
                        onKeyDown={(e) => e.key === 'Escape' && search('')}
                        prefix={<SearchOutlined />}
                        placeholder={tr('搜索任务') + ' · Ctrl+K'}
                        style={{ width: 185 }}
                      />
                      {filtering && (
                        <Space size={4} wrap data-board-filters="">
                          {tag && (
                            <Tag closable onClose={() => pickTag('')}>
                              {tr('标签')} #{tag}
                            </Tag>
                          )}
                          {needle && (
                            <Tag closable onClose={() => search('')}>
                              {tr('搜索')} {q.trim()}
                            </Tag>
                          )}
                          {tag && needle && (
                            <Button
                              size="small"
                              type="link"
                              onClick={() => {
                                pickTag('')
                                search('')
                              }}
                            >
                              {tr('清除全部')}
                            </Button>
                          )}
                        </Space>
                      )}
                      {newTask}
                    </>
                  )}
                </div>
                <div className="stats">
                  <span>
                    {items.length} {tr('项任务')}
                  </span>
                  <span>Worker · {offline ? '—' : liveWorkers.length}</span>
                  {!offline &&
                    liveWorkers.slice(0, 5).map(({ t, i }) => (
                      <button
                        key={t.id + i}
                        className="worker-pin"
                        title={t.title + ' · ' + t.workers.jobs[i]?.title}
                        onClick={() => select(t.id)}
                      >
                        W{i + 1}
                      </button>
                    ))}
                  <span>
                    {items.filter((t) => t.busy).length} {tr('执行中')}
                  </span>
                  <span>{records.reduce((n, t) => n + t.tokens, 0).toLocaleString()} tokens</span>
                </div>
                {page === '项目演进' ? (
                  <Timeline
                    key={project.id}
                    detailId={task?.id}
                    clock={clock}
                    history={history?.pid === project.id ? history : ''}
                    items={items}
                    select={select}
                    more={async () => {
                      try {
                        const next = await api('history', { pid: project.id, skip: history.commits.length })
                        graph((h) =>
                          h !== history
                            ? h
                            : {
                                ...next,
                                commits: [
                                  ...h.commits,
                                  ...next.commits.filter((c) => !h.commits.some((x) => x.sha === c.sha)),
                                ],
                              },
                        )
                      } catch (e) {
                        error(e)
                      }
                    }}
                  />
                ) : page === '活动记录' ? (
                  <Log
                    rows={items
                      .flatMap((t) => t.events.map((e) => ({ ...e, title: t.title })))
                      .sort((a, b) => b.at - a.at)}
                  />
                ) : (
                  <div className="board">
                    {Object.entries(stages).map(([k, label]) => {
                      let group = visible.filter((t) => t.stage === k)
                      const total = group.length
                      // Completed tasks newest delivery first; only the latest five unless expanded.
                      if (k === 'done')
                        group = [...group].sort((a, b) => (deliveredAt(b) || -1) - (deliveredAt(a) || -1))
                      const folded = k === 'done' && !filtering && !older && total > 5
                      if (folded) group = group.slice(0, 5)
                      return (
                        <div key={k} className={'lane ' + k}>
                          <div className="laneTitle">
                            {stageIcons[k]}
                            {label}
                            <span className="count">{total}</span>
                          </div>
                          {group.map((t) => (
                            <button key={t.id} className="card" onClick={() => select(t.id)}>
                              <div className="row">
                                <small className="muted">{when(t.updated)}</small>
                                {elapsedOf(t, clock) != null && (
                                  <small className="muted" data-elapsed="">
                                    · {duration(elapsedOf(t, clock))}
                                  </small>
                                )}
                                <div className="spacer" />
                                <span
                                  role="button"
                                  tabIndex={0}
                                  className="copyId"
                                  data-copy-id={t.id}
                                  aria-label={tr('复制任务 ID')}
                                  title={tr('复制任务 ID')}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    navigator.clipboard
                                      .writeText(t.id)
                                      .then(() => message.success(tr('已复制任务 ID')))
                                      .catch(error)
                                  }}
                                >
                                  <CopyOutlined />
                                </span>
                              </div>
                              <h3>{t.title}</h3>
                              {t.tags?.length > 0 && (
                                <div className="tags">
                                  {[...t.tags]
                                    .sort(
                                      (a, b) =>
                                        !!(needle && b.toLowerCase().includes(needle)) -
                                        !!(needle && a.toLowerCase().includes(needle)),
                                    )
                                    .map((name) => (
                                      <span
                                        key={name}
                                        role="button"
                                        tabIndex={0}
                                        data-tag={name}
                                        className={'tagChip' + (name === tag ? ' on' : '')}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          pickTag(name)
                                        }}
                                      >
                                        #{name}
                                      </span>
                                    ))}
                                </div>
                              )}
                              {t.workers?.jobs?.length > 0 && (
                                <div className="row">
                                  {t.workers.jobs.map((j, i) => (
                                    <small
                                      key={i}
                                      className={
                                        'worker-pin ' +
                                        (t.busy && t.workers.active?.includes(i) ? 'active' : '')
                                      }
                                      title={j.title}
                                    >
                                      W{i + 1}
                                      {t.workers.done?.includes(String(i)) ? '✓' : ''}
                                    </small>
                                  ))}
                                </div>
                              )}
                              <LiveLine task={t} animate={!offline} />
                              <p>{t.goal}</p>
                              {t.steps?.length > 0 && (
                                <Progress
                                  size="small"
                                  percent={Math.round(
                                    (t.steps.filter((x) => x.done).length * 100) / t.steps.length,
                                  )}
                                  showInfo={false}
                                />
                              )}
                              <div className="row">
                                {t.trashing ? (
                                  <Tag>
                                    <LoadingOutlined /> {tr('正在移入回收站')}
                                  </Tag>
                                ) : t.busy ? (
                                  <Tag>
                                    <LoadingOutlined /> {roles[t.busy] || tr('运行中')}
                                  </Tag>
                                ) : t.paused ? (
                                  <Tag>{t.question ? tr('等待答复') : tr('已暂停')}</Tag>
                                ) : t.problem ? (
                                  <Tag className="needs-action" icon={<ExclamationCircleOutlined />}>
                                    {tr('需处理')}
                                  </Tag>
                                ) : t.delivery ? (
                                  <DeliveryTag t={t} />
                                ) : (
                                  <span>
                                    <BranchesOutlined /> {t.branch}
                                  </span>
                                )}
                                <div className="spacer" />
                                {t.tokens.toLocaleString()} tokens
                              </div>
                            </button>
                          ))}
                          {group.length === 0 && <div className="none">{tr('暂无任务')}</div>}
                          {k === 'done' && !filtering && total > 5 && (
                            <Button type="text" block data-done-fold="" onClick={() => unfold(!older)}>
                              {older ? tr('收起更早的任务') : tr('展开更早的任务') + ' · ' + (total - 5)}
                            </Button>
                          )}
                          {page === '任务看板' && k === 'draft' && (
                            <Button type="text" block onClick={newDraft}>
                              {tr('＋ 新建任务')}
                            </Button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </main>
        <Modal
          title={isMain ? tr('新建 Main 会话') : tr('新建任务')}
          open={panel === '新建任务'}
          destroyOnHidden
          onCancel={closeDraft}
          okButtonProps={{ disabled: reading || !form.title?.trim() || !form.goal?.trim() }}
          okText={isMain ? tr('进入会话') : tr('创建任务')}
          confirmLoading={pending}
          onOk={create}
        >
          <Field label={tr('任务名称')}>
            <Input
              value={form.title}
              maxLength={120}
              onChange={(e) => edit({ ...form, title: e.target.value })}
              placeholder={tr('例如，增加报表导出')}
            />
          </Field>
          <Field label={tr('需求与验收条件')}>
            <Input.TextArea
              rows={6}
              value={form.goal}
              onChange={(e) => edit({ ...form, goal: e.target.value })}
              placeholder={tr('说明要改变什么，以及如何验收')}
            />
          </Field>
          <Field label={tr('执行方案')}>
            <Select
              value={form.preset || ''}
              onChange={(preset) => edit({ ...form, preset })}
              options={[
                { label: tr('跟随全局角色分配'), value: '' },
                ...(state.presets || []).map((x) => ({ label: x.name, value: x.id })),
              ]}
            />
          </Field>
          <Field
            label={tr('仓库上下文（可选）')}
            hint={tr(
              '最多选 6 个已跟踪的 UTF-8 文件，每个 64 KB 以内。创建时保存当前内容，后续发送给任务模型，请排除敏感信息。',
            )}
          >
            <Select
              mode="multiple"
              allowClear
              showSearch
              maxCount={6}
              maxTagCount={3}
              placeholder={tr('搜索文件名或路径')}
              options={catalog}
              value={form.contextPaths || []}
              onChange={(contextPaths) => edit({ ...form, contextPaths })}
            />
          </Field>
          <label className="attach">
            {tr(
              '最多 5 份附件，UTF-8 文本每份 64 KB，PNG / JPEG / WebP 每份 1 MB。附件会作为任务上下文发送给所选模型。',
            )}
            <input
              type="file"
              disabled={reading || pending}
              multiple
              onChange={async (e) => {
                const token = draftToken.current
                setReading(true)
                const files = Array.from(e.target.files)
                edit((old) => ({ ...old, references: [] }))
                try {
                  const references = await readAttachments(files)
                  if (token === draftToken.current) edit((old) => ({ ...old, references }))
                } catch (err) {
                  error(err)
                  e.target.value = ''
                } finally {
                  if (token === draftToken.current) setReading(false)
                }
              }}
            />
          </label>
        </Modal>
        <Modal
          centered
          className="project-picker"
          width={1050}
          title={tr('项目控制面板')}
          open={switching}
          destroyOnHidden
          footer={null}
          onCancel={() => switcher(false)}
        >
          <Overview
            current={project?.id}
            choose={(id) => {
              switcher(false)
              choose(id)
            }}
            connect={() => {
              switcher(false)
              connect()
            }}
          />
        </Modal>
        {panel && panel !== '新建任务' && <Panel key={panel + (project?.id || '')} name={panel} />}
        {task && (
          <Task
            key={task.id}
            focus={focus?.task === task.id ? focus : null}
            close={() => {
              select('')
              locate(null)
            }}
          />
        )}
      </div>
    </Context.Provider>
  )
}
const sampleId = new URLSearchParams(location.search).get('sample')
function Root() {
  const lang = useLanguage()
  return (
    <ConfigProvider
      locale={lang === 'zh' ? zhCN : enUS}
      theme={{
        token: {
          colorPrimary: '#121212',
          colorPrimaryBg: '#eeeeee',
          colorPrimaryBgHover: '#e3e3e3',
          colorPrimaryBorder: '#b0b0b0',
          colorPrimaryBorderHover: '#676767',
          colorPrimaryHover: '#363636',
          colorPrimaryActive: '#000000',
          colorInfo: '#303030',
          colorInfoBg: '#f5f5f5',
          colorInfoBorder: '#d8d8d8',
          colorSuccess: '#151515',
          colorSuccessBg: '#f0f0f0',
          colorSuccessBorder: '#bdbdbd',
          colorWarning: '#333333',
          colorWarningBg: '#fafafa',
          colorWarningBorder: '#adadad',
          colorError: '#161616',
          colorErrorBg: '#f4f4f4',
          colorErrorBgHover: '#e8e8e8',
          colorErrorBorder: '#858585',
          colorErrorOutline: 'rgba(0,0,0,0.18)',
          colorWarningOutline: 'rgba(0,0,0,0.18)',
          colorLink: '#151515',
          colorLinkHover: '#555555',
          colorLinkActive: '#000000',
          colorTextBase: '#111111',
          colorBgBase: '#ffffff',
          controlOutline: 'rgba(0,0,0,0.15)',
          borderRadius: 8,
          colorText: '#161616',
          colorBorder: '#d6d6d6',
          fontFamily: 'Segoe UI, Microsoft YaHei, sans-serif',
          controlHeight: 36,
        },
        components: {
          Button: { primaryShadow: 'none', dangerShadow: 'none' },
          Segmented: { itemSelectedBg: '#161616', itemSelectedColor: '#fff' },
          Progress: { defaultColor: '#111111' },
        },
      }}
    >
      <AntApp>{sampleId ? <SampleWindow id={sampleId} /> : <Shell />}</AntApp>
    </ConfigProvider>
  )
}
createRoot(document.querySelector('#root')).render(<Root />)
