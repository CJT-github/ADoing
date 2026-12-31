import { tr } from './language'
import React, { useState, useEffect } from 'react'
import { Button, Select, Alert, Empty } from 'antd'
import { api } from './shared'
const kinds = {
  get '?'() {
    return tr('未跟踪')
  },
  get A() {
    return tr('新增')
  },
  get D() {
    return tr('删除')
  },
  get M() {
    return tr('修改')
  },
  get T() {
    return tr('类型变化')
  },
}
export function Changes({ task }) {
  const [tick, refresh] = useState(0),
    [files, list] = useState(null),
    [name, choose] = useState(''),
    [data, show] = useState(null)
  useEffect(() => {
    let ignore = false
    list(null)
    show(null)
    api('changes', { id: task.id })
      .then((rows) => {
        if (ignore) return
        list(rows)
        choose((old) => (rows.some((r) => r.name === old) ? old : rows[0]?.name || ''))
      })
      .catch((e) => {
        if (!ignore) show({ notice: String(e) })
      })
    return () => {
      ignore = true
    }
  }, [tick, task.sha, task.busy])
  useEffect(() => {
    if (!name || !files) return
    let ignore = false
    show(null)
    api('filePatch', { id: task.id, path: name })
      .then((v) => {
        if (!ignore) show(v)
      })
      .catch((e) => {
        if (!ignore) show({ notice: String(e) })
      })
    return () => {
      ignore = true
    }
  }, [name, files])
  const options = files?.map((r) => ({
    value: r.name,
    label: (kinds[r.kind] || r.kind) + '　' + r.name + (r.add != null ? '　+' + r.add + ' −' + r.del : ''),
  }))
  return (
    <>
      <div className="row">
        <b>
          {files?.length || 0} {tr('个文件')}
        </b>
        <Select
          style={{ flex: 1, minWidth: 0 }}
          showSearch
          value={name || undefined}
          options={options}
          onChange={choose}
          placeholder={tr('选择文件')}
        />
        <Button onClick={() => refresh((n) => n + 1)}>{tr('刷新差异')}</Button>
      </div>
      {!files?.length && files && <Empty description={tr('暂无变更')} />}
      {data?.notice && <Alert type="warning" title={data.notice} />}
      {data?.truncated && <Alert type="warning" title={tr('预览已截断，请在任务目录核对完整内容')} />}
      {data?.patch != null && (
        <pre className="patch">
          {data.patch.split('\n').map((l, i) => (
            <div key={i} className={l.startsWith('+') ? 'plus' : l.startsWith('-') ? 'minus' : ''}>
              {l}
            </div>
          ))}
        </pre>
      )}
    </>
  )
}
