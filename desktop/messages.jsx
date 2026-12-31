import React, { useContext, useEffect, useState } from 'react'
import { Alert, Badge, Button, Drawer, Empty, Space, Tag, Tooltip } from 'antd'
import { BellOutlined, CheckOutlined } from '@ant-design/icons'
import { tr } from './language'
import { Context, when } from './shared'
import { inbox, loadRead, saveRead } from './inbox'

const PAGE = 20
export function Bell({ open: openTask }) {
  const { state, project, message } = useContext(Context)
  const [visible, show] = useState(false)
  const [limit, more] = useState(PAGE)
  const [read, keep] = useState(() => loadRead(project.id))
  const [missing, lost] = useState('')
  useEffect(() => {
    keep(loadRead(project.id))
    lost('')
  }, [project.id])
  const rows = inbox(state.tasks, project.id, read.keys)
  const unread = rows.filter((r) => r.unread)
  // Only the explicit action marks messages read; viewing, closing or jumping never does.
  function mark(keys) {
    const next = saveRead(project.id, [...read.keys, ...keys])
    keep(next)
    return next.saved
  }
  function go(row) {
    if (!state.tasks.some((t) => t.id === row.task && !t.deleted)) {
      lost(row.key)
      return
    }
    lost('')
    show(false)
    openTask(row.task, row.submission, row.message)
  }
  return (
    <>
      <Tooltip title={tr('项目消息')}>
        <Badge dot={unread.length > 0} offset={[-6, 6]}>
          <Button
            type="text"
            aria-label={tr('项目消息') + (unread.length ? ' · ' + unread.length : '')}
            icon={<BellOutlined />}
            onClick={() => {
              more(PAGE)
              show(true)
            }}
          />
        </Badge>
      </Tooltip>
      <Drawer
        open={visible}
        onClose={() => show(false)}
        destroyOnHidden
        size={420}
        title={tr('项目消息')}
        extra={
          <Tooltip title={tr('全部标为已读')}>
            <Button
              type="text"
              aria-label={tr('全部标为已读')}
              data-read-all=""
              disabled={!unread.length}
              icon={<CheckOutlined />}
              onClick={() => {
                if (mark(unread.map((r) => r.key))) message.success(tr('已全部标为已读，事项仍需处理'))
              }}
            />
          </Tooltip>
        }
      >
        {!read.saved && (
          <Alert
            type="warning"
            showIcon
            data-read-unsaved=""
            title={tr('已读状态无法保存在此浏览器，本次仅在当前页面生效')}
          />
        )}
        {missing && <Alert type="info" showIcon data-target-missing="" title={tr('原任务已移入回收站或已删除')} />}
        {rows.length === 0 && <Empty description={tr('暂无需要处理的事项或交付')} />}
        <div className="inbox">
          {rows.slice(0, limit).map((r) => (
            <button
              key={r.key}
              data-notice={r.key}
              className={'inboxRow' + (r.unread ? ' unread' : '')}
              onClick={() => go(r)}
            >
              <Space wrap size={4}>
                <Tag className={r.kind === 'completion' ? 'verified' : undefined}>
                  {r.kind === 'completion' ? tr('已完成') : tr('需关注')}
                </Tag>
                <b>{tr(r.label)}</b>
                {r.sha && <code>{r.sha.slice(0, 10)}</code>}
                {r.approved && <Tag>{tr('已批准')}</Tag>}
                {r.handled && <Tag>{tr('已处理')}</Tag>}
                {!r.unread && r.actionable && <small className="muted">{tr('已读')}</small>}
              </Space>
              <div className="title">{r.title}</div>
              {r.detail && <small className="muted">{r.detail}</small>}
              <small className="muted">{when(r.at)}</small>
            </button>
          ))}
        </div>
        {rows.length > limit && (
          <Button block type="text" onClick={() => more(limit + PAGE)}>
            {tr('加载更早的消息')}
          </Button>
        )}
      </Drawer>
    </>
  )
}
