// 工单列表页
const state = { status: '', priority: '', keyword: '', sort: 'id', dir: 'asc', page: 1, perPage: 10 }
const $ = (id) => document.getElementById(id)

async function load() {
  const q = new URLSearchParams()
  if (state.status) q.set('status', state.status)
  if (state.priority) q.set('priority', state.priority)
  if (state.keyword) q.set('keyword', state.keyword)
  q.set('sort', state.sort)
  q.set('dir', state.dir)
  q.set('page', state.page)
  q.set('perPage', state.perPage)
  const res = await fetch(`/api/tickets?${q}`)
  const data = await res.json()
  render(data)
}

function render(data) {
  const el = $('list')
  if (data.items.length === 0) {
    el.innerHTML = '<div class="empty" data-testid="empty">暂无工单</div>'
  } else {
    const arrow = (key) => state.sort === key ? (state.dir === 'asc' ? 'asc' : 'desc') : ''
    el.innerHTML = `<table data-testid="tickets"><thead><tr>
      <th data-key="id" data-testid="sort-id" class="${arrow('id')}">ID</th>
      <th data-key="title" data-testid="sort-title" class="${arrow('title')}">标题</th>
      <th data-key="status" data-testid="sort-status" class="${arrow('status')}">状态</th>
      <th data-key="priority" data-testid="sort-priority" class="${arrow('priority')}">优先级</th>
      <th data-key="assignee" data-testid="sort-assignee" class="${arrow('assignee')}">指派人</th>
    </tr></thead><tbody>` + data.items.map((t) => `<tr>
      <td>${t.id}</td><td><a href="/src/pages/detail.html?id=${t.id}" data-testid="link-${t.id}">${t.title}</a></td>
      <td>${statusName(t.status)}</td><td>${t.priority}</td><td>${t.assignee}</td></tr>`).join('') + '</tbody></table>'
  }
  $('pageInfo').textContent = `第 ${data.page} / ${data.pages} 页，共 ${data.total} 条`
  $('prev').disabled = data.page <= 1
  $('next').disabled = data.page >= data.pages
}

const statusName = (s) => ({ open: '待处理', pending: '处理中', closed: '已关闭' })[s] ?? s

$('list').addEventListener('click', (e) => {
  const th = e.target.closest('th[data-key]')
  if (!th) return
  const key = th.dataset.key
  if (state.sort !== key) {
    state.sort = key
    state.dir = 'asc'
  } else if (state.dir === 'asc') {
    state.dir = 'desc'
  }
  load()
})

$('status').addEventListener('change', (e) => {
  state.status = e.target.value
  state.page = 1
  load()
})
$('priority').addEventListener('change', (e) => {
  state.priority = e.target.value
  load()
})
$('search').addEventListener('click', () => {
  state.keyword = $('keyword').value.trim()
  state.page = 1
  load()
})
$('keyword').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('search').click() })
$('perPage').addEventListener('change', (e) => {
  state.perPage = Number(e.target.value)
  state.page = 1
  load()
})
$('prev').addEventListener('click', () => { if (state.page > 1) { state.page -= 1; load() } })
$('next').addEventListener('click', () => { state.page += 1; load() })

// 初始化：从 URL 恢复状态
const initial = new URLSearchParams(location.search)
state.status = initial.get('status') ?? ''
state.priority = initial.get('priority') ?? ''
load()
