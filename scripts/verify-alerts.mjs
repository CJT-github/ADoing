// Test the desktop relay without requesting actual OS permission or showing a notification.
import assert from 'node:assert/strict'
import { alertsFor } from '../desktop/notifications.js'
const sent = []
let asked = 0,
  focused = 0
const live = []
globalThis.window = { focus: () => focused++ }
globalThis.Notification = class {
  static permission = 'default'
  static async requestPermission() {
    asked++
    return (this.permission = 'granted')
  }
  constructor(title, options) {
    this.title = title
    this.options = options
    live.push(this)
  }
  close() {
    this.closed = true
    this.onclose?.()
  }
}
let consent = false
const relay = alertsFor(
  (data) => sent.push(data),
  { confirm: async () => consent },
  () => false,
)
const check = (request) => relay.receive({ type: 'adoing-permission', token: 'permission', request })
await check(false)
assert.equal(sent.at(-1).value, 'default')
await check(true)
assert.equal(asked, 0)
const alert = {
  type: 'adoing-alert',
  token: 'target',
  title: 'Main',
  body: 'Task ready',
  tag: 'project:review',
}
await relay.receive(alert)
assert.equal(sent.at(-1).type, 'adoing-alert-error')
assert.equal(live.length, 0)
consent = true
await check(true)
assert.equal(asked, 1)
assert.equal(sent.at(-1).value, 'granted')
await relay.receive(alert)
assert.equal(live[0].options.tag, alert.tag)
assert.equal(live[0].options.silent, true)
live[0].onclick()
assert.equal(focused, 1)
assert.deepEqual(sent.at(-1), { type: 'adoing-click', token: 'target' })
await relay.receive({ type: 'adoing-close', token: 'target' })
assert.ok(live[0].closed)
await relay.receive({ ...alert, token: 'another' })
relay.dispose()
assert.ok(live[1].closed)
live[1].onclick()
assert.equal(focused, 1)
console.log('PASS desktop alert permission, click routing, close and cleanup')
const { notice, notificationSound } = await import('../desktop/notifications.js')
const review = { stage: 'review', submission: 's1', sha: 'abcd' }
assert.equal(notice({ ...review, busy: 'review' }), null)
assert.equal(notice({ main: true, chat: [{ by: 'Main', body: 'hi' }] }), null)
assert.equal(notice(review).type, 'attention')
assert.notEqual(notice(review).key, notice({ ...review, submission: 's2' }).key)
assert.equal(notice({ ...review, stage: 'done' }), null)
assert.equal(notice({ ...review, stage: 'done', command: 'node -v' }).type, 'attention')
assert.equal(notice({ ...review, stage: 'done', integratedPass: 'abcd' }).type, 'completion')
assert.equal(notice({ ...review, deleted: true }), null)
const failed = {
  ...review,
  stage: 'done',
  command: 'node -v',
  delivery: 'recheckFailed',
  problem: 'exit 3',
  deliveries: [{ id: review.submission, checks: [{ id: 'c1', kind: 'recheck', ok: false }] }],
}
assert.equal(notice(failed).title, '合并后复测失败')
assert.equal(notice({ ...failed, updated: 99 }).key, notice(failed).key)
const { inbox } = await import('../desktop/inbox.js')
const sub = (id, sha, checks) => ({ id, sha, at: 1, checks: [{ id: id + 'c', kind: 'submit', ok: true, at: 2 }, ...checks] })
const resent = {
  id: 't1',
  pid: 'p',
  title: 'T',
  stage: 'review',
  sha: 'abcd',
  submission: 's2',
  updated: 5,
  deliveries: [sub('s1', 'abcd', []), sub('s2', 'abcd', [])],
}
let box = inbox([resent], 'p')
assert.deepEqual(
  box.map((r) => [r.key, r.actionable, !!r.handled]),
  [
    ['review/s2', true, false],
    ['review/s1', false, true],
  ],
)
assert.equal(box[0].unread, true)
box = inbox([resent], 'p', ['review/s2'])
assert.equal(box[0].unread, false, 'read is not handled')
assert.equal(box[0].actionable, true)
const merged = {
  ...resent,
  stage: 'done',
  delivery: 'recheckFailed',
  problem: 'exit 3',
  deliveries: [
    sub('s1', 'abcd', []),
    sub('s2', 'abcd', [
      { id: 'm', kind: 'merge', ok: true, at: 3 },
      { id: 'r1', kind: 'recheck', ok: false, at: 4 },
    ]),
  ],
}
box = inbox([merged], 'p')
assert.equal(box[0].key, 'failed/r1')
assert.equal(box[0].actionable, true)
assert(box.find((r) => r.key === 'review/s2').approved)
assert(!box.some((r) => r.key.startsWith('error/')), 'recheck failure is not duplicated as an error')
assert.equal(inbox([{ ...merged, deleted: 9 }], 'p').length, 0)
assert.equal(inbox([merged], 'other').length, 0)
merged.deliveries[1].checks.push({ id: 'r2', kind: 'recheck', ok: true, at: 6 })
box = inbox([{ ...merged, delivery: 'verified', problem: '' }], 'p')
assert.equal(box[0].key, 'pass/r2', 'newest first when nothing is pending')
assert.equal(box.find((r) => r.key === 'pass/r2').kind, 'completion')
assert(box.find((r) => r.key === 'failed/r1').handled)
assert(!box.some((r) => r.unread))
console.log('PASS message inbox versions, read vs handled vs approved, deleted targets')
assert.notEqual(
  notice({ ...failed, deliveries: [{ id: review.submission, checks: [{ id: 'c2', kind: 'recheck', ok: false }] }] }).key,
  notice(failed).key,
)
assert.equal(await notificationSound().play(), false)
let started = 0,
  closed = 0
globalThis.AudioContext = class {
  state = 'running'
  currentTime = 1
  createOscillator() {
    return {
      frequency: {},
      connect: (node) => node,
      start() {
        started++
      },
      stop() {},
    }
  }
  createGain() {
    return {
      gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
    }
  }
  async close() {
    closed++
  }
}
const sound = notificationSound()
assert(await sound.play())
sound.dispose()
assert.equal(started, 1)
assert.equal(closed, 1)
// R11: a notification opens the submission it was raised for, even after a resubmission.
{
  const { target, notice: describe } = await import('../desktop/notifications.js')
  const first = { id: 't1', pid: 'p', title: 'A', stage: 'review', sha: 'aaa', submission: 's1' }
  const one = target(first, describe(first))
  const second = { ...first, submission: 's2' }
  const two = target(second, describe(second))
  assert.equal(one.submission, 's1')
  assert.equal(two.submission, 's2')
  assert.equal(target({ id: 'm', pid: 'p', main: true }, { key: 'proposal/x' }).submission, null)
  // A paused task keeps one key across unrelated updates, so it is not re-announced.
  const paused = { id: 't2', pid: 'p', paused: true, job: { run: 'r1' }, updated: 1 }
  assert.equal(describe(paused).key, describe({ ...paused, updated: 2 }).key)
}
// R11: read marks are per browser storage and project; a failing store keeps them in the page.
{
  const { loadRead, saveRead } = await import('../desktop/inbox.js')
  const store = () => {
    const m = new Map()
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }
  }
  const a = store(),
    b = store()
  assert.deepEqual(saveRead('p1', ['review/s1'], a), { keys: ['review/s1'], saved: true })
  assert.deepEqual(loadRead('p1', a).keys, ['review/s1'])
  assert.deepEqual(loadRead('p2', a).keys, [], '项目隔离')
  assert.deepEqual(loadRead('p1', b).keys, [], '浏览器/地址隔离')
  const broken = { getItem: () => { throw Error('denied') }, setItem: () => { throw Error('full') } }
  assert.deepEqual(loadRead('p1', broken), { keys: [], saved: false })
  assert.deepEqual(saveRead('p1', ['x', 'x'], broken), { keys: ['x'], saved: false })
}
console.log('PASS versioned review, verification, quiet messages, sound preview and cleanup')

const {mainAlerts,deliveryCards}=await import('../desktop/notifications.js')
const main={main:true,id:'session',pid:'p',chat:[{id:'a1',by:'Main',purpose:'attention',body:'check'},{id:'n1',by:'Main',purpose:'normal'},{id:'a2',by:'Worker',purpose:'attention'}]}
assert.deepEqual(mainAlerts(main).map(a=>a.key),['attention/a1'])
assert.equal(inbox([main],'p')[0].message,'a1')
assert.equal(inbox([main],'p',['attention/a1'])[0].unread,false)
assert.equal(mainAlerts({...main,main:false}).length,0)
const verifiedDelivery={...resent,origin:main.id,deliveries:[sub('s2','abcd',[{id:'r1',kind:'recheck',ok:false},{id:'r2',kind:'recheck',ok:true}])]}
const cards=deliveryCards([verifiedDelivery],main)
assert.equal(cards.filter(c=>c.purpose==='completion').length,1)
assert.equal(cards.find(c=>c.purpose==='completion').id,'pass/r2')
assert.equal(deliveryCards([verifiedDelivery],{...main,pid:'other'}).length,0)
console.log('PASS Main attention routing and verified delivery purposes')
