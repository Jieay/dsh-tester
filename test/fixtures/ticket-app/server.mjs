/**
 * 工单系统服务端：静态页面 + REST API + 内存数据。
 * 业务规则见 docs/DESIGN.md。
 */
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT ?? 4789)
const PRIORITIES = ['P0', 'P1', 'P2']
const STATUSES = ['open', 'pending', 'closed']

/** 内存数据：33 条工单，重启即重置。 */
let tickets = []
let nextId = 1
function seed() {
  tickets = []
  nextId = 1
  const titles = ['登录页验证码不显示', '导出报表缺少金额列', '批量分配偶发失败', '移动端菜单遮挡',
    '详情页加载缓慢', '筛选后统计数字不更新', '邮件通知延迟', '附件上传超限提示不友好', '排序箭头方向反了',
    '搜索特殊字符报错', '权限配置不生效', '日志时间戳时区错误', '打印样式错乱', '重复提交工单',
    '列表分页跳页错误', '详情页返回丢失筛选', '批量导出超时', '状态流转卡住', '备注无法删除', '首页统计为空']
  for (let i = 0; i < 33; i += 1) {
    tickets.push({
      id: nextId++,
      title: titles[i % titles.length] + (i >= titles.length ? ` #${Math.floor(i / titles.length) + 1}` : ''),
      status: STATUSES[i % 3],
      priority: PRIORITIES[i % 3],
      assignee: ['张伟', '李娜', '王强', '赵敏'][i % 4],
      description: `这是第 ${i + 1} 条工单的描述`,
      notes: [],
      createdAt: `2026-12-${String((i % 28) + 1).padStart(2, '0')} 09:${String(i % 60).padStart(2, '0')}`,
    })
  }
}
seed()

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

const readBody = (req) => new Promise((resolve) => {
  let raw = ''
  req.on('data', (chunk) => { raw += chunk })
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}) } catch { resolve({}) } })
})

/** 工单列表：筛选、搜索、排序、分页。 */
function listTickets(q) {
  const status = q.get('status') ?? ''
  const priority = q.get('priority') ?? ''
  const keyword = (q.get('keyword') ?? '').trim()
  const sortKey = q.get('sort') ?? 'id'
  const sortDir = q.get('dir') ?? 'desc'
  const page = Math.max(1, Number(q.get('page') ?? 1) || 1)
  const perPage = Math.min(100, Math.max(1, Number(q.get('perPage') ?? 10) || 10))

  let rows = tickets
  if (status) rows = rows.filter((t) => t.status === status)
  if (priority) rows = rows.filter((t) => t.priority === priority)
  // D-13：空关键词等同于不过滤
  if (keyword) rows = rows.filter((t) => t.title.toLowerCase().includes(keyword.toLowerCase()))

  const dir = sortDir === 'asc' ? 1 : -1
  rows = [...rows].sort((a, b) => {
    const av = a[sortKey] ?? ''
    const bv = b[sortKey] ?? ''
    return av < bv ? -1 * dir : av > bv ? 1 * dir : 0
  })

  const total = rows.length
  const start = (page - 1) * perPage
  return { items: rows.slice(start, start + perPage), total, page, perPage, pages: Math.max(1, Math.ceil(total / perPage)) }
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'api') return false

  if (req.method === 'GET' && parts[1] === 'tickets' && parts.length === 2) {
    return json(res, 200, listTickets(url.searchParams)), true
  }

  if (req.method === 'GET' && parts[1] === 'tickets' && parts[2]) {
    const t = tickets.find((x) => x.id === Number(parts[2]))
    return json(res, t ? 200 : 404, t ?? { error: 'not found' }), true
  }

  if (req.method === 'POST' && parts[1] === 'tickets' && parts.length === 2) {
    const body = await readBody(req)
    const title = String(body.title ?? '').trim()
    if (title.length > 50) return json(res, 400, { error: '标题不能超过 50 字' }), true
    if (!PRIORITIES.includes(body.priority)) return json(res, 400, { error: '优先级无效' }), true
    const t = {
      id: nextId++,
      title,
      status: 'open',
      priority: body.priority,
      assignee: body.assignee ?? '未指派',
      description: String(body.description ?? ''),
      notes: [],
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    }
    tickets.unshift(t)
    return json(res, 201, t), true
  }

  if (req.method === 'PUT' && parts[1] === 'tickets' && parts[2]) {
    const t = tickets.find((x) => x.id === Number(parts[2]))
    if (!t) return json(res, 404, { error: 'not found' }), true
    const body = await readBody(req)
    if (body.status && !STATUSES.includes(body.status)) return json(res, 400, { error: '状态无效' }), true
    if (body.priority && !PRIORITIES.includes(body.priority)) return json(res, 400, { error: '优先级无效' }), true
    if (body.status) t.status = body.status
    if (body.priority) t.priority = body.priority
    return json(res, 200, t), true
  }

  if (req.method === 'POST' && parts[1] === 'tickets' && parts[2] && parts[3] === 'notes') {
    const t = tickets.find((x) => x.id === Number(parts[2]))
    if (!t) return json(res, 404, { error: 'not found' }), true
    const body = await readBody(req)
    if (!String(body.text ?? '').trim()) return json(res, 400, { error: '备注不能为空' }), true
    t.notes.push({ id: t.notes.length + 1, text: String(body.text), at: new Date().toISOString().slice(0, 16).replace('T', ' ') })
    return json(res, 201, t.notes.at(-1)), true
  }

  return json(res, 404, { error: 'unknown api' }), true
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json' }

createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  if (await handleApi(req, res, url)) return

  let path = url.pathname === '/' ? '/src/pages/index.html' : url.pathname
  const file = join(ROOT, path)
  if (!file.startsWith(ROOT) || !existsSync(file) || readFileSync(file).length === 0) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end('not found')
  }
  res.writeHead(200, { 'content-type': MIME[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream' })
  res.end(readFileSync(file))
}).listen(PORT, '127.0.0.1', () => {
  console.log(`ticket-app on http://127.0.0.1:${PORT}/`)
})
