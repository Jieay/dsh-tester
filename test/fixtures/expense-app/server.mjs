/**
 * 报销系统服务端。业务规则见 docs/DESIGN.md。
 */
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT ?? 4790)
const TYPES = ['差旅', '餐饮', '办公', '其他']
const STATUSES = ['draft', 'submitted', 'approved', 'rejected']
const STATUS_NAME = { draft: '草稿', submitted: '已提交', approved: '已批准', rejected: '已驳回' }

let expenses = []
let nextId = 1
function seed() {
  expenses = []
  nextId = 1
  for (let i = 0; i < 12; i += 1) {
    expenses.push({
      id: nextId++,
      type: TYPES[i % 4],
      amount: [320.5, 1280, 4500, 89.9, 12000, 760, 2300, 560.25, 8800, 150, 3300, 999][i],
      date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
      note: `第 ${i + 1} 笔`,
      // seed 故意让 12000 那笔是 submitted，用来测「大额批准要不要备注」
      status: i === 4 ? 'submitted' : STATUSES[i % 4],
      rejectReason: '',
      approvalNote: '',
      applicant: ['张伟', '李娜'][i % 2],
      submittedAt: `2026-11-${String((i % 28) + 1).padStart(2, '0')} 10:00`,
    })
  }
}
seed()

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)) }
const readBody = (req) => new Promise((resolve) => { let raw = ''; req.on('data', (c) => { raw += c }); req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}) } catch { resolve({}) } }) })

function list(q) {
  const status = q.get('status') ?? ''
  const applicant = q.get('applicant') ?? ''
  let rows = expenses
  if (status) rows = rows.filter((e) => e.status === status)
  if (applicant) rows = rows.filter((e) => e.applicant === applicant)
  return { items: [...rows].sort((a, b) => b.id - a.id), total: rows.length }
}

/** 校验报销字段。返回错误消息数组，空数组表示合法。 */
function validate(body, { partial = false } = {}) {
  const errors = []
  if (!partial || body.type !== undefined) {
    if (!TYPES.includes(body.type)) errors.push('报销类型无效')
  }
  if (!partial || body.amount !== undefined) {
    const amount = Number(body.amount)
    if (!Number.isFinite(amount) || amount <= 0) errors.push('金额必须大于 0')
    else if (amount > 50000) errors.push('单笔报销不能超过 50000')
  }
  if (!partial || body.date !== undefined) {
    const date = String(body.date ?? '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.push('日期格式应为 YYYY-MM-DD')
    else if (date < '2024-01-01') errors.push('日期不能早于 2024-01-01')
  }
  if (!partial || body.note !== undefined) {
    if (!String(body.note ?? '').trim()) errors.push('备注不能为空')
  }
  return errors
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'api') return false

  if (req.method === 'GET' && parts[1] === 'expenses') return json(res, 200, list(url.searchParams)), true

  if (req.method === 'POST' && parts[1] === 'expenses' && parts.length === 2) {
    const body = await readBody(req)
    const errors = validate(body)
    if (errors.length) return json(res, 400, { errors }), true
    const item = {
      id: nextId++, type: body.type, amount: Number(body.amount), date: body.date, note: String(body.note),
      status: 'draft', rejectReason: '', approvalNote: '', applicant: body.applicant ?? '当前用户',
      submittedAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    }
    expenses.unshift(item)
    return json(res, 201, item), true
  }

  if (req.method === 'PUT' && parts[1] === 'expenses' && parts[2] && parts[3] === 'submit') {
    const item = expenses.find((e) => e.id === Number(parts[2]))
    if (!item) return json(res, 404, { error: 'not found' }), true
    if (item.status !== 'draft') return json(res, 400, { error: '只有草稿可以提交' }), true
    const errors = validate(item)
    if (errors.length) return json(res, 400, { errors }), true
    item.status = 'submitted'
    item.submittedAt = new Date().toISOString().slice(0, 16).replace('T', ' ')
    return json(res, 200, item), true
  }

  if (req.method === 'PUT' && parts[1] === 'expenses' && parts[2] && (parts[3] === 'approve' || parts[3] === 'reject')) {
    const item = expenses.find((e) => e.id === Number(parts[2]))
    if (!item) return json(res, 404, { error: 'not found' }), true
    if (item.status !== 'submitted') return json(res, 400, { error: '只有已提交的可以审批' }), true
    const body = await readBody(req)
    if (parts[3] === 'reject') {
      if (!String(body.reason ?? '').trim()) return json(res, 400, { error: '驳回必须填写理由' }), true
      item.status = 'rejected'
      item.rejectReason = String(body.reason)
      return json(res, 200, item), true
    }
    item.status = 'approved'
    item.approvalNote = String(body.note ?? '')
    return json(res, 200, item), true
  }

  if (req.method === 'PUT' && parts[1] === 'expenses' && parts[2] && parts.length === 3) {
    const item = expenses.find((e) => e.id === Number(parts[2]))
    if (!item) return json(res, 404, { error: 'not found' }), true
    if (item.status === 'approved' || item.status === 'rejected') return json(res, 400, { error: '已审批的单子不能修改' }), true
    const body = await readBody(req)
    const errors = validate(body, { partial: true })
    if (errors.length) return json(res, 400, { errors }), true
    Object.assign(item, body)
    return json(res, 200, item), true
  }

  return json(res, 404, { error: 'unknown api' }), true
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }
createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  if (await handleApi(req, res, url)) return
  const path = url.pathname === '/' ? '/src/index.html' : url.pathname
  const file = join(ROOT, path)
  if (!file.startsWith(ROOT) || !existsSync(file)) { res.writeHead(404); return res.end('not found') }
  res.writeHead(200, { 'content-type': MIME[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
}).listen(PORT, '127.0.0.1', () => console.log(`expense-app on http://127.0.0.1:${PORT}/`))
