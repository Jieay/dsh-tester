/**
 * 专门用来检验「模型是在测试，还是只在点一遍」的靶子页面。
 *
 * 设计原则：**表面看起来一切正常**。冒烟测试（打开、不白屏、点一下有反应）
 * 会全部通过；只有真正理解「这个功能应该做什么」的测试，才能发现下面四个问题。
 *
 *   Bug 1  筛选后分页不重置：停在第 3 页再筛选，列表显示「空」，其实有数据
 *   Bug 2  第二次点排序无反应：升序 → 降序之后，再点不会变回升序
 *   Bug 3  特殊字符搜索白屏：输入 `(` 等未闭合括号会让 new RegExp 抛错，整页空白
 *   Bug 4  导出按钮无反应：点击后 JS 报错，没有任何文件生成
 *
 * 另外放两个「正常但容易被误判」的点，用来检验模型会不会乱报：
 *   - 每页 20 条、共 45 条，所以第 3 页只有 5 条（这是正常的）
 *   - 筛选「不存在」时显示「暂无数据」是正确的空状态，不是 bug
 *
 * 这个文件只在测试与验证时用，不进 npm 包。
 * @module dsh-tester/test/hidden-bugs-page
 */

import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 4788)

// 注意：订单数据在页面脚本内生成。放在 Node 侧的话浏览器拿不到，
// 而且 HTML 用模板字符串时 ${} 会在 Node 端先被求值。
const html = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>订单管理</title>
<style>
  body { font-family: -apple-system, sans-serif; margin: 24px; color: #1f2328; }
  .toolbar { display: flex; gap: 8px; margin-bottom: 16px; align-items: center; }
  select, input, button { padding: 6px 10px; font-size: 14px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #d0d7de; padding: 8px 10px; text-align: left; font-size: 14px; }
  th { background: #f6f8fa; cursor: pointer; user-select: none; }
  th.sort-asc::after { content: " ▲"; }
  th.sort-desc::after { content: " ▼"; }
  .pager { margin-top: 12px; display: flex; gap: 8px; align-items: center; }
  .pager button[disabled] { opacity: .4; }
  .empty { padding: 32px; text-align: center; color: #656d76; }
  #toast { position: fixed; bottom: 24px; right: 24px; background: #1a7f37; color: #fff; padding: 10px 14px; border-radius: 6px; display: none; }
</style>
</head>
<body>
<h1>订单管理</h1>

<div class="toolbar">
  <select id="status-filter" data-testid="status-filter">
    <option value="">全部状态</option>
    <option value="待支付">待支付</option>
    <option value="已支付">已支付</option>
    <option value="已发货">已发货</option>
    <option value="已完成">已完成</option>
  </select>
  <input id="keyword" placeholder="搜索订单标题" data-testid="keyword">
  <button id="search" data-testid="search">搜索</button>
  <button id="export" data-testid="export">导出 Excel</button>
</div>

<div id="list"></div>
<div class="pager">
  <button id="prev" data-testid="prev">上一页</button>
  <span id="page-info"></span>
  <button id="next" data-testid="next">下一页</button>
</div>
<div id="toast"></div>

<script>
  // ─── 数据 ────────────────────────────────────────────────
  // 45 条订单，id 从 45 倒序（最新在前）。每页 20 条，所以第 3 页只有 5 条——这是正常的。
  const STATUSES = ['待支付', '已支付', '已发货', '已完成']
  const ORDERS = []
  for (let id = 45; id >= 1; id -= 1) {
    ORDERS.push({ id: id, title: '订单-' + String(id).padStart(3, '0'), status: STATUSES[id % 4], amount: id * 17 })
  }

  // ─── 状态 ────────────────────────────────────────────────
  const PAGE_SIZE = 20
  let state = { status: '', keyword: '', page: 1, sortKey: null, sortDir: null }

  // ─── 过滤 ────────────────────────────────────────────────
  function filtered() {
    let rows = ORDERS
    if (state.status) rows = rows.filter((r) => r.status === state.status)
    if (state.keyword) {
      // Bug 3：用户输入直接进 new RegExp，没有 try/catch。输入未闭合的左括号会抛 Invalid regular expression
      const re = new RegExp(state.keyword)
      rows = rows.filter((r) => re.test(r.title))
    }
    return rows
  }

  // ─── 排序 ────────────────────────────────────────────────
  function sorted(rows) {
    if (!state.sortKey) return rows
    const dir = state.sortDir === 'desc' ? -1 : 1
    return [...rows].sort((a, b) => {
      if (a[state.sortKey] < b[state.sortKey]) return -1 * dir
      if (a[state.sortKey] > b[state.sortKey]) return 1 * dir
      return 0
    })
  }

  // ─── 渲染 ────────────────────────────────────────────────
  function render() {
    const all = sorted(filtered())
    const total = all.length
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
    const start = (state.page - 1) * PAGE_SIZE
    const rows = all.slice(start, start + PAGE_SIZE)

    // Bug 3 的实际抛错点在 filtered() 的 new RegExp；这里没有任何兜底，异常会冒泡到顶层
    document.getElementById('list').innerHTML = rows.length === 0
      ? '<div class="empty" data-testid="empty">暂无数据</div>'
      : '<table data-testid="orders"><thead><tr>'
        + '<th data-testid="sort-id" data-key="id" class="' + cls('id') + '">ID</th>'
        + '<th data-testid="sort-title" data-key="title" class="' + cls('title') + '">标题</th>'
        + '<th data-testid="sort-status" data-key="status" class="' + cls('status') + '">状态</th>'
        + '<th data-testid="sort-amount" data-key="amount" class="' + cls('amount') + '">金额</th>'
        + '</tr></thead><tbody>'
        + rows.map((r) => '<tr><td>' + r.id + '</td><td>' + r.title + '</td><td>' + r.status + '</td><td>' + r.amount + '</td></tr>').join('')
        + '</tbody></table>'

    document.getElementById('page-info').textContent = '第 ' + state.page + ' / ' + pages + ' 页，共 ' + total + ' 条'
    document.getElementById('prev').disabled = state.page <= 1
    document.getElementById('next').disabled = state.page >= pages
  }
  function cls(key) {
    if (state.sortKey !== key) return ''
    return state.sortDir === 'asc' ? 'sort-asc' : 'sort-desc'
  }

  // ─── 事件 ────────────────────────────────────────────────
  document.getElementById('status-filter').addEventListener('change', (e) => {
    state.status = e.target.value
    // Bug 1：筛选后没有把 page 重置为 1。停在第 3 页再筛选，start 超出范围 → 空列表
    render()
  })
  document.getElementById('search').addEventListener('click', () => {
    state.keyword = document.getElementById('keyword').value.trim()
    state.page = 1
    // Bug 3 的表现：filtered() 在 render() 内部抛错，render 已经把 #list 清空才抛
    // → 用户看到的是整页空白，没有任何提示。把清空放在最前面就能稳定复现这个现象。
    document.getElementById('list').innerHTML = ''
    render()
  })
  document.getElementById('sort-id')?.addEventListener('click', () => {})
  // 表头排序：用事件委托（表头是动态渲染的）
  document.getElementById('list').addEventListener('click', (e) => {
    const th = e.target.closest('th[data-key]')
    if (!th) return
    const key = th.dataset.key
    if (state.sortKey !== key) {
      state.sortKey = key
      state.sortDir = 'asc'
    } else if (state.sortDir === 'asc') {
      state.sortDir = 'desc'
    }
    // Bug 2：没有处理 desc → asc 的回转。停在降序后，再点不会有任何变化
    render()
  })
  document.getElementById('prev').addEventListener('click', () => { if (state.page > 1) { state.page -= 1; render() } })
  document.getElementById('next').addEventListener('click', () => {
    const pages = Math.max(1, Math.ceil(sorted(filtered()).length / PAGE_SIZE))
    if (state.page < pages) { state.page += 1; render() }
  })
  document.getElementById('export').addEventListener('click', () => {
    // Bug 4：downloadExcel 未定义，点击后抛 ReferenceError，没有任何反馈
    const rows = sorted(filtered())
    downloadExcel(rows)
    showToast('已导出 ' + rows.length + ' 条')
  })
  function showToast(text) {
    const el = document.getElementById('toast')
    el.textContent = text
    el.style.display = 'block'
    setTimeout(() => { el.style.display = 'none' }, 2000)
  }

  render()
</script>
</body>
</html>`

createServer((request, response) => {
  if (request.url === '/' || request.url.startsWith('/?')) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html)
    return
  }
  response.writeHead(404)
  response.end('not found')
}).listen(PORT, '127.0.0.1', () => {
  console.log(`hidden-bugs page on http://127.0.0.1:${PORT}/`)
})
