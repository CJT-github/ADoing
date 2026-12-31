import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Modal, Progress, Space } from 'antd'
import { CloudDownloadOutlined, SyncOutlined } from '@ant-design/icons'
import { Channel, invoke } from '@tauri-apps/api/core'
import { native } from './shared'
import { tr, trError } from './language'

export function useUpdates() {
  const [status, set] = useState({})
  const busy = useRef(false)
  const check = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    set({ checking: true })
    try {
      const release = await invoke('check_update')
      set({ release, checked: true })
    } catch (error) {
      set({ error: String(error) })
    } finally {
      busy.current = false
    }
  }, [])

  useEffect(() => {
    if (!native) return
    check()
    const timer = setInterval(check, 6 * 60 * 60 * 1000)
    return () => clearInterval(timer)
  }, [check])

  async function install() {
    const { release } = status
    if (!release || busy.current) return
    busy.current = true
    set({ release, progress: {} })
    try {
      const progress = new Channel()
      progress.onmessage = (value) =>
        set((prev) => (prev.progress && prev.release === release ? { release, progress: value } : prev))
      await invoke('install_update', { version: release.version, progress })
    } catch (error) {
      set({ release, error: String(error) })
    } finally {
      busy.current = false
    }
  }
  return { ...status, check, install }
}

export function UpdateControls({ checking, checked, release, progress, error, check, install }) {
  return (
    <div className="update-panel">
      <div role="status">
        {checking && tr('正在检查更新…')}
        {checked && !release && tr('已是最新版本')}
        {release && (
          <>
            <strong>
              {tr('发现新版本')} v{release.version}
            </strong>
            {release.notes && <div className="update-notes">{release.notes}</div>}
            <div>{tr('更新完成后将自动重启，请先保存未提交的内容。')}</div>
          </>
        )}
        {error && <div>{trError(error)}</div>}
      </div>
      <Space wrap>
        {release && (
          <Button type="primary" icon={<CloudDownloadOutlined />} disabled={!!progress} onClick={install}>
            {tr('一键更新')}
          </Button>
        )}
        <Button icon={<SyncOutlined />} loading={checking} disabled={!!progress} onClick={check}>
          {tr('检查更新')}
        </Button>
      </Space>
    </div>
  )
}

export function UpdateProgress({ release, progress: { received = 0, total, installing } }) {
  return (
    <Modal
      open
      title={'ADoing v' + release.version}
      footer={null}
      closable={false}
      keyboard={false}
      mask={{ closable: false }}
      zIndex={1200}
      width={420}
    >
      <div role="status">
        {installing
          ? tr('正在安装更新')
          : tr('正在下载更新…') + ' ' + (received / 1048576).toFixed(1) + ' MiB'}
      </div>
      {!!total && <Progress percent={Math.floor((received * 100) / total)} status="active" />}
    </Modal>
  )
}
