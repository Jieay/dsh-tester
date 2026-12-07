const $ = (id) => document.getElementById(id)
const STATUS_NAME = { draft: '草稿', submitted: '已提交', approved: '已批准', rejected: '已驳回' }
let editing = null  // null = 新建；数字 = 编辑某条草稿

async function loadList() {
  const q = new URLSearchParams()
  if ($('status').value) q.set('status', $('status').value)
  const data = await (await fetch(`/api/expenses?${q}`)).json()
  $('list').innerHTML = data.items.length === 0
    ? '<div class="empty" data-testid="empty">暂无报销</div>'
    : '<table data-testid="expenses"><thead><tr><th>ID</th><th>类型</th><th>金额</th><th>日期</th><th>状态</th><th>申请人</th><th></th></tr></thead><tbody>'
      + data.items.map((e) => `<tr data-testid="row-${e.id}">
          <td>${e.id}</td><td>${e.type}</td><td>${e.amount.toFixed(2)}</td><td>${e.date}</td>
          <td><span class="badge ${e.status}">${STATUS_NAME[e.status]}</span></td><td>${e.applicant}</td>
          <td>${actionsFor(e)}</td></tr>`).join('') + '</tbody></table>'
}

function actionsFor(e) {
  const btns = []
  if (e.status === 'draft') btns.push(`<button data-act="edit" data-id="${e.id}">编辑</button>`, `<button data-act="submit" data-id="${e.id}">提交</button>`)
  if (e.status === 'submitted') btns.push(`<button data-act="approve" data-id="${e.id}">批准</button>`, `<button data-act="reject" data-id="${e.id}">驳回</button>`)
  if (e.status === 'rejected') btns.push(`<button data-act="edit" data-id="${e.id}">重新编辑</button>`)
  btns.push(`<button data-act="view" data-id="${e.id}">查看</button>`)
  return btns.join(' ')
}

function openForm(item) {
  editing = item ? item.id : null
  $('formTitle').textContent = item ? `编辑报销 #${item.id}` : '新建报销'
  $('type').value = item?.type ?? ''
  $('amount').value = item?.amount ?? ''
  $('date').value = item?.date ?? ''
  $('note').value = item?.note ?? ''
  $('error').textContent = ''
  $('form').hidden = false
}

function readForm() {
  return { type: $('type').value, amount: $('amount').value, date: $('date').value, note: $('note').value }
}

async function save(andSubmit) {
  $('error').textContent = ''
  const body = readForm()
  if (!body.type) return showError('请选择类型')
  if (!body.amount || Number(body.amount) <= 0) return showError('金额必须大于 0')
  if (!body.date) return showError('请选择日期')
  if (!body.note.trim()) return showError('备注不能为空')

  const res = await fetch(editing ? `/api/expenses/${editing}` : '/api/expenses', {
    method: editing ? 'PUT' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const e = await res.json()
    return showError((e.errors ?? [e.error]).join('；'))
  }
  const saved = await res.json()
  if (andSubmit) {
    const sub = await fetch(`/api/expenses/${saved.id}/submit`, { method: 'PUT' })
    if (!sub.ok) { const e = await sub.json(); return showError((e.errors ?? [e.error]).join('；')) }
  }
  $('form').hidden = true
  editing = null
  await loadList()
  toast('已保存')
}
function showError(msg) { $('error').textContent = msg }
function toast(text) { const el = $('toast') ?? (() => { const d = document.createElement('div'); d.id = 'toast'; d.className = 'toast'; document.body.appendChild(d); return d })(); el.textContent = text; el.style.display = 'block'; setTimeout(() => { el.style.display = 'none' }, 1500) }

$('new').addEventListener('click', () => openForm(null))
$('cancel').addEventListener('click', () => { $('form').hidden = true; editing = null })
$('save').addEventListener('click', () => save(false))
$('submit').addEventListener('click', () => save(true))
$('status').addEventListener('change', loadList)

$('list').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]')
  if (!btn) return
  const id = Number(btn.dataset.id)
  const act = btn.dataset.act
  if (act === 'view') {
    const item = await (await fetch(`/api/expenses/${id}`)).json().catch(() => null)
    const all = await (await fetch('/api/expenses')).json()
    const it = all.items.find((x) => x.id === id)
    $('detail').innerHTML = it ? `<div data-testid="detail"><h3>#${it.id} ${it.type} ¥${it.amount.toFixed(2)}</h3>
      <p>状态：${STATUS_NAME[it.status]} · ${it.date} · ${it.applicant}</p>
      <p>备注：${it.note}</p>
      ${it.rejectReason ? `<p data-testid="reject-reason">驳回理由：${it.rejectReason}</p>` : ''}
      ${it.approvalNote ? `<p data-testid="approval-note">审批备注：${it.approvalNote}</p>` : ''}</div>` : '<p>不存在</p>'
    return
  }
  if (act === 'edit') {
    const all = await (await fetch('/api/expenses')).json()
    openForm(all.items.find((x) => x.id === id))
    return
  }
  if (act === 'submit') {
    const res = await fetch(`/api/expenses/${id}/submit`, { method: 'PUT' })
    if (!res.ok) { const err = await res.json(); return showError((err.errors ?? [err.error]).join('；')) }
    await loadList()
    return
  }
  if (act === 'approve' || act === 'reject') {
    const row = btn.closest('tr')
    let box = row.querySelector('.review-box')
    if (!box) {
      box = document.createElement('div')
      box.className = 'review-box'
      box.innerHTML = `<input data-testid="review-input" placeholder="${act === 'reject' ? '驳回理由（必填）' : '审批备注（可留空）'}">`
        + `<button data-act="confirm" data-id="${id}" data-kind="${act}">确认</button>`
      row.querySelector('td:last-child').appendChild(box)
      return
    }
    box.remove()
  }
  if (act === 'confirm') {
    const input = btn.parentElement.querySelector('input')
    const res = await fetch(`/api/expenses/${id}/${btn.dataset.kind}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(btn.dataset.kind === 'reject' ? { reason: input.value } : { note: input.value }) })
    if (!res.ok) { const err = await res.json(); return showError((err.errors ?? [err.error]).join('；')) }
    await loadList()
  }
})

loadList()
