// 自定义 picker：trigger 点开/收起，menu 懒渲染，item 用 click 选中。
// 没有 <select>，所以 web_flow 的 `select` 动作对它无效；`click` 能用但要先点 trigger。
// 真实组件库（Ant/Van/Element 的 Select）就是这种结构。
const state = { status: '', priority: '' }
function bindPicker(id, key, label) {
  const root = document.getElementById(id)
  const trigger = root.querySelector('.picker-trigger')
  let menu = null
  const OPTIONS = key === 'status'
    ? [['', '全部状态'], ['todo', '待办'], ['doing', '进行中'], ['done', '已完成']]
    : [['', '全部优先级'], ['P0', 'P0'], ['P1', 'P1'], ['P2', 'P2']]
  const open = () => {
    if (menu) return
    menu = document.createElement('div')
    menu.className = 'picker-menu'
    menu.innerHTML = OPTIONS.map(([v, t]) => `<div class="picker-item" data-value="${v}">${t}</div>`).join('')
    menu.addEventListener('click', (e) => {
      const item = e.target.closest('.picker-item')
      if (!item) return
      state[key] = item.dataset.value
      trigger.textContent = (item.textContent || label) + ' ▾'
      close()
      load()
    })
    root.appendChild(menu)
  }
  const close = () => { menu?.remove(); menu = null }
  trigger.addEventListener('click', (e) => { e.stopPropagation(); menu ? close() : open() })
}
document.addEventListener('click', () => document.querySelectorAll('.picker-menu').forEach((m) => { m.hidden = true }))
async function load() {
  const q = new URLSearchParams()
  if (state.status) q.set('status', state.status)
  if (state.priority) q.set('priority', state.priority)
  const data = await (await fetch('/api/tasks?' + q)).json()
  document.getElementById('list').innerHTML = `<table data-testid="tasks"><thead><tr><th>ID</th><th>标题</th><th>状态</th><th>优先级</th></tr></thead><tbody>`
    + data.items.map((t) => `<tr><td>${t.id}</td><td>${t.title}</td><td>${t.status}</td><td>${t.priority}</td></tr>`).join('')
    + `</tbody></table><p data-testid="count">共 ${data.total} 条</p>`
}
bindPicker('status-picker', 'status', '全部状态')
bindPicker('pri-picker', 'priority', '全部优先级')
load()
