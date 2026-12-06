// 在 Node 中模拟小程序运行时（wx / Page），用页面的真实 JS 调用真实 Flask 后端，
// 走通管理端与志愿者端主流程，并检查 WXML 引用的字段在页面 data 中都存在。
// 一般通过 python scripts/frontend_check.py 调用；断言依赖 database/seed.py 的演示数据。
// 用法：node scripts/simulate_miniprogram.js <miniprogram 目录绝对路径> [后端地址]
const path = require('path')
const fs = require('fs')
const ROOT = path.resolve(process.argv[2])
const BASE = process.argv[3] || 'http://127.0.0.1:5055'

const storage = {}
const log = { toasts: [], modals: [], nav: [] }
let modalAnswer = true
global.getApp = () => ({ globalData: {} })
global.wx = {
  request({ url, method, data, header, success, fail, complete }) {
    let full = BASE + new URL(url).pathname
    const init = { method, headers: header }
    if (method === 'GET' && data && Object.keys(data).length) full += '?' + new URLSearchParams(data)
    else if (method !== 'GET' && data !== undefined) init.body = JSON.stringify(data)
    fetch(full, init).then(async (r) => { success({ statusCode: r.status, data: await r.json() }); complete && complete() })
      .catch((e) => { fail && fail(e); complete && complete() })
  },
  getStorageSync: (k) => storage[k] || '', setStorageSync: (k, v) => { storage[k] = v }, removeStorageSync: (k) => { delete storage[k] },
  showToast: (o) => log.toasts.push(o.title), showLoading() {}, hideLoading() {},
  showModal: (o) => { log.modals.push(`${o.title}｜${o.content}`); o.success && o.success({ confirm: modalAnswer }) },
  reLaunch: (o) => log.nav.push('reLaunch ' + o.url), navigateTo: (o) => log.nav.push('navigateTo ' + o.url),
  redirectTo: (o) => log.nav.push('redirectTo ' + o.url), navigateBack: () => log.nav.push('back'),
  setNavigationBarTitle() {}, stopPullDownRefresh() {}
}
let captured
global.Page = (cfg) => { captured = cfg }
global.App = () => {}
global.Component = () => {}

function setPath(obj, p, v) {
  const keys = p.replace(/\[(\d+)\]/g, '.$1').split('.')
  let o = obj
  keys.slice(0, -1).forEach((k) => { o = o[k] })
  o[keys[keys.length - 1]] = v
}
function load(page) {
  const file = path.join(ROOT, page + '.js')
  Object.keys(require.cache).forEach((k) => { if (k.startsWith(ROOT)) delete require.cache[k] })
  require(file)
  const inst = Object.assign({}, captured)
  inst.data = JSON.parse(JSON.stringify(captured.data || {}))
  inst.setData = function (patch) { Object.entries(patch).forEach(([k, v]) => setPath(this.data, k, v)) }
  inst.__page = page
  return inst
}
const tick = (ms = 150) => new Promise((r) => setTimeout(r, ms))
const ev = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } })

// 校验 WXML 中引用的数据字段在页面 data 里确实存在
function checkBindings(inst) {
  const wxml = fs.readFileSync(path.join(ROOT, inst.__page + '.wxml'), 'utf8')
  const problems = []
  const loops = {}
  for (const m of wxml.matchAll(/<[^>]*wx:for="\{\{(\w+(?:\.\w+)*)\}\}"[^>]*>/g)) {
    const itemName = (m[0].match(/wx:for-item="(\w+)"/) || [0, 'item'])[1]
    ;(loops[itemName] = loops[itemName] || []).push(m[1])
  }
  const get = (obj, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
  const exprs = [...wxml.matchAll(/\{\{(.*?)\}\}/gs)].map((m) => m[1])
  const refs = new Set()
  exprs.forEach((e) => (e.replace(/'[^']*'/g, '').match(/[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+/g) || []).forEach((r) => refs.add(r)))
  for (const ref of refs) {
    const [head, ...rest] = ref.split('.')
    if (head === 'item' || head === 'tag' || head === 'group' || loops[head]) {
      const lists = (loops[head] || []).map((l) => {
        // 嵌套循环：group.items
        if (l.includes('.')) { const [h2, ...r2] = l.split('.'); const outer = (loops[h2] || []).map((x) => get(inst.data, x)).find((a) => a && a.length); return outer ? get(outer[0], r2.join('.')) : undefined }
        return get(inst.data, l)
      }).filter((a) => Array.isArray(a) && a.length)
      if (!lists.length) continue // 列表为空无法校验
      if (!lists.some((a) => a.some((x) => get(x, rest.join('.')) !== undefined))) problems.push(ref)
    } else if (get(inst.data, ref) === undefined && !ref.startsWith('events[')) {
      problems.push(ref)
    }
  }
  return problems
}

async function show(page, options = {}) {
  const inst = load(page)
  if (inst.onLoad) await inst.onLoad(options)
  if (inst.onShow) await inst.onShow()
  await tick()
  return inst
}
function report(name, inst, extra) {
  const bad = checkBindings(inst)
  if (bad.length) process.exitCode = 1
  console.log(`${bad.length ? '✗' : '✓'} ${name}${extra ? '  ' + extra : ''}${bad.length ? '  未定义字段: ' + bad.join(', ') : ''}`)
}
function assert(cond, msg) { if (!cond) throw new Error(msg + '\nToasts: ' + log.toasts.join(' / ')) }

;(async () => {
  // ---------------- 管理端 ----------------
  let p = load('pages/login/login')
  p.onLoad()
  p.fillDemo(ev({ index: 0 }))
  await p.submit(); await tick()
  assert(storage.auth && storage.auth.role === 'admin', 'admin login stored')
  assert(log.nav.pop() === 'reLaunch /pages/admin/dashboard/dashboard', 'redirect to dashboard')
  report('login(admin)', p)

  p = await show('pages/admin/dashboard/dashboard')
  assert(p.data.stats && p.data.gaps.length > 0, 'dashboard stats')
  report('dashboard', p, `缺口 ${p.data.stats.total_gap} 人，缺员班次 ${p.data.gaps.length}`)
  const gapBefore = p.data.stats.total_gap

  p = await show('pages/admin/shifts/shifts')
  assert(p.data.shifts.length === 8, 'active shifts = 8')
  report('shifts', p, `未结束 ${p.data.shifts.length} 个`)
  p.switchScope(ev({ key: 'ended' })); await tick()
  assert(p.data.shifts.length === 2, 'ended shifts 2')

  // 调度页：冲突、满员、停用、成功、取消
  p = await show('pages/admin/schedule/schedule', { id: 7 })
  report('schedule(7)', p, `名单 ${p.data.roster.length}，报名 ${p.data.applications.length}，候选 ${p.data.candidates.length}`)
  log.modals = []
  await p.assign(ev({ id: 5, name: '钱球员' })); await tick()
  assert(log.modals[0] && log.modals[0].includes('已有其他班次'), 'conflict modal: ' + log.modals[0])
  await p.assign(ev({ id: 10, name: '王停用' })); await tick()
  assert(log.modals[1] && log.modals[1].includes('已停用'), 'inactive modal')
  await p.assign(ev({ id: 17, name: '韩检票' })); await tick(300)
  assert(p.data.shift.assigned_count === 2, 'assigned count updated to 2')
  console.log('  弹窗: ' + log.modals.join(' / '))
  const target = p.data.roster.find((r) => r.name === '韩检票')
  await p.cancel(ev({ id: target.assignment_id, name: '韩检票' })); await tick(300)
  assert(p.data.shift.assigned_count === 1, 'cancel updates count')
  p = await show('pages/admin/schedule/schedule', { id: 9 })
  log.modals = []
  await p.assign(ev({ id: 12, name: '陈物资' })); await tick()
  assert(log.modals[0] && log.modals[0].includes('满员'), 'full modal')
  report('schedule(9 满员)', p, log.modals[0])
  p = await show('pages/admin/schedule/schedule', { id: 3 })
  report('schedule(3 进行中)', p, p.data.roster.map((r) => r.statusText).join('/'))

  p = await show('pages/admin/volunteers/volunteers')
  report('volunteers', p, `${p.data.list.length} 人`)
  p = await show('pages/admin/volunteer-edit/volunteer-edit', { id: 1 })
  report('volunteer-edit', p, p.data.form.name)
  p = await show('pages/admin/volunteer-edit/volunteer-edit')
  p.onInput(ev({ field: 'student_no' }, '20261234')); p.onInput(ev({ field: 'name' }, '测试新人'))
  log.modals = []
  await p.submit(); await tick()
  assert(log.modals[0] && log.modals[0].includes('234'), 'new volunteer modal ' + log.modals[0])
  p = await show('pages/admin/volunteer-edit/volunteer-edit')
  p.onInput(ev({ field: 'student_no' }, '20261234')); p.onInput(ev({ field: 'name' }, '重复'))
  log.modals = []
  await p.submit(); await tick()
  assert(log.modals[0] && log.modals[0].includes('已存在'), 'dup student modal')
  console.log('  新增/重复学号: ' + log.modals[0])

  p = await show('pages/admin/catalog/catalog')
  report('catalog', p, `${p.data.events.length} 赛事 / ${p.data.roles.length} 岗位`)
  p.switchTab(ev({ key: 'roles' }))
  report('catalog(roles)', p)
  p = await show('pages/admin/event-edit/event-edit', { id: 1 }); report('event-edit', p, p.data.form.name)
  p = await show('pages/admin/role-edit/role-edit', { id: 1 }); report('role-edit', p, p.data.form.name)

  p = await show('pages/admin/shift-edit/shift-edit', { id: 5 })
  report('shift-edit(5)', p, `${p.data.form.start_date} ${p.data.form.start_time}`)
  p = await show('pages/admin/shift-edit/shift-edit', { event_id: 2 })
  p.pickRole(ev({}, 0))
  // Use a future date relative to the page clock, even after the original demo date.
  const future = new Date(p.data.form.start_date + 'T12:00:00')
  future.setDate(future.getDate() + 2)
  const dateString = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const startDate = dateString(future)
  future.setDate(future.getDate() + 1)
  const endDate = dateString(future)
  p.pickTime(ev({ field: 'start_date' }, startDate))
  p.pickTime(ev({ field: 'start_time' }, '20:00'))
  assert(p.data.form.end_date === endDate && p.data.form.end_time === '00:00', 'auto end time ' + JSON.stringify(p.data.form))
  log.toasts = []
  await p.submit(); await tick()
  assert(log.toasts.includes('班次已创建'), 'shift created ' + log.toasts)

  p = await show('pages/admin/dashboard/dashboard')
  assert(p.data.stats.total_gap === gapBefore + 3, `gap updated ${gapBefore} -> ${p.data.stats.total_gap}`)

  // ---------------- 志愿者端 ----------------
  delete storage.auth
  p = load('pages/login/login'); p.onLoad()
  p.fillDemo(ev({ index: 1 }))
  await p.submit(); await tick()
  assert(log.nav.pop() === 'reLaunch /pages/volunteer/my-schedule/my-schedule', 'volunteer redirect')

  p = await show('pages/admin/dashboard/dashboard')
  assert(log.nav.pop() === 'reLaunch /pages/login/login', 'volunteer blocked from admin page')

  p = await show('pages/volunteer/my-schedule/my-schedule')
  report('my-schedule', p, p.data.groups.map((g) => `${g.title}${g.items.length}`).join(' '))
  const live = p.data.groups[0].items[0]
  assert(live.can_checkin, 'can checkin live shift')
  await p.checkin(ev({ id: live.assignment_id })); await tick(300)
  const after = p.data.groups[0].items[0]
  assert(after.can_checkout && after.statusText.includes('已签到'), 'after checkin shows checkout')
  await p.checkout(ev({ id: live.assignment_id })); await tick(300)
  console.log('  签到签退后: ' + p.data.groups.map((g) => g.title + ':' + g.items.map((i) => i.statusText).join(',')).join(' | '))

  p = await show('pages/volunteer/positions/positions')
  report('positions', p, p.data.list.map((x) => x.action.text).join('/'))
  const open = p.data.list.find((x) => x.action.tap === 'apply')
  await p.onAction(ev({ id: open.shift_id, tap: 'apply' })); await tick(300)
  const applied = p.data.list.find((x) => x.shift_id === open.shift_id)
  assert(applied.action.text === '已报名，待安排' && applied.action.cls === 'btn-off', 'button turns grey')
  await p.withdraw(ev({ id: applied.application_id, shift: applied.shift_id })); await tick(300)
  assert(p.data.list.find((x) => x.shift_id === open.shift_id).action.text === '报名', 'withdraw resets')

  p = await show('pages/volunteer/my-hours/my-hours')
  report('my-hours', p, `${p.data.summary.hours} 小时 / ${p.data.details.length} 条`)

  p = await show('pages/password/password')
  p.onInput(ev({ field: 'old_password' }, '260002')); p.onInput(ev({ field: 'new_password' }, 'abc123')); p.onInput(ev({ field: 'confirm' }, 'abc123'))
  log.toasts = []
  await p.submit(); await tick()
  assert(log.toasts.includes('密码已修改'), 'password changed')
  report('password', p)

  // 失效 token → 回登录页
  storage.auth.token = 'bad'
  p = await show('pages/volunteer/my-hours/my-hours'); await tick(1000)
  assert(log.nav.includes('reLaunch /pages/login/login'), '401 redirects to login')
  console.log(process.exitCode ? '\n有断言失败' : '\n全部通过')
})().catch((err) => { console.error(err); process.exitCode = 1 })
