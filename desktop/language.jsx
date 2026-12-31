import React, { useSyncExternalStore } from 'react'
import english from './english.json'
const listeners = new Set()
let preference = 'auto'
let temporary = false
try {
  preference = localStorage.getItem('adoing.language') || 'auto'
} catch {
  temporary = true
}

export function language() {
  if (preference === 'en' || preference === 'zh') return preference
  const preferred = (navigator.languages || [navigator.language]).find((s) => /^(en|zh)(-|$)/i.test(s))
  return preferred?.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function tr(key) {
  return language() === 'en' ? (english[key] ?? key) : key
}
// Service errors arrive as Chinese chains such as "context: cause · detail". In English each
// part is translated on its own; a known prefix also covers messages with variable endings.
const prefixes = Object.keys(english)
  .filter((k) => k.length >= 4)
  .sort((a, b) => b.length - a.length)
function part(text) {
  if (english[text]) return english[text]
  const trimmed = text.trim()
  if (english[trimmed]) return english[trimmed]
  const k = prefixes.find((p) => trimmed.startsWith(p))
  return k ? english[k] + trimmed.slice(k.length) : text
}
export function trError(text) {
  const raw = String(text)
  if (language() !== 'en') return raw
  if (english[raw]) return english[raw]
  return raw
    .split(/(: | · |：)/)
    .map((piece, i) => (i % 2 ? piece : part(piece)))
    .join('')
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function notify() {
  document.documentElement.lang = language() === 'zh' ? 'zh-CN' : 'en'
  listeners.forEach((fn) => fn())
}
window.addEventListener('languagechange', notify)
window.addEventListener('storage', (e) => {
  if (e.key === 'adoing.language') {
    preference = e.newValue || 'auto'
    notify()
  }
})
notify()

export function useLanguage() {
  useSyncExternalStore(subscribe, () => preference + language() + temporary)
  return language()
}
export function Language() {
  useLanguage()
  return (
    <label className="language">
      <span>{tr('语言')}</span>
      <select
        data-language=""
        aria-label={tr('语言')}
        value={preference}
        onChange={(e) => {
          preference = e.target.value
          try {
            localStorage.setItem('adoing.language', preference)
            temporary = false
          } catch {
            temporary = true
          }
          notify()
        }}
      >
        <option value="auto">{tr('跟随浏览器')}</option>
        <option value="zh">简体中文</option>
        <option value="en">English</option>
      </select>
      {temporary && <small>{tr('仅本次有效')}</small>}
    </label>
  )
}
