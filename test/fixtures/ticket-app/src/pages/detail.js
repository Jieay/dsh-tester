const $ = (id) => document.getElementById(id)
const id = new URLSearchParams(location.search).get('id')
let ticket = null

async function load() {
  const res = await fetch(`/api/tickets/${id}`)
  if (!res.ok) { document.body.innerHTML = '<p>工单不存在</p>'; return }
  ticket = await res.json()
  $('title').textContent = `#${ticket.id} ${ticket.title}`
  $('desc').textContent = ticket.description
  $('status').innerHTML = ['open', 'pending', 'closed'].map((s) => `<option value="${s}" ${s === ticket.status ? 'selected' : ''}>${({ open: '待处理', pending: '处理中', closed: '已关闭' })[s]}</option>`).join('')
  $('priority').innerHTML = ['P0', 'P1', 'P2'].map((p) => `<option value="${p}" ${p === ticket.priority ? 'selected' : ''}>${p}</option>`).join('')
  $('notes').innerHTML = ticket.notes.map((n) => `<li data-testid="note-${n.id}">${n.at} — ${n.text}</li>`).join('') || '<li data-testid="no-notes">暂无备注</li>'
}

$('save').addEventListener('click', async () => {
  $('error').textContent = ''
  const res = await fetch(`/api/tickets/${id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: $('status').value, priority: $('priority').value }),
  })
  if (res.ok) { ticket = await res.json(); toast('已保存') }
  else { const e = await res.json(); $('error').textContent = e.error }
})

$('addNote').addEventListener('click', async () => {
  const text = $('noteText').value.trim()
  const res = await fetch(`/api/tickets/${id}/notes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
  if (res.ok) { $('noteText').value = ''; await load(); toast('备注已添加') }
  else { const e = await res.json(); $('error').textContent = e.error }
})

function toast(text) { const el = $('toast'); el.textContent = text; el.style.display = 'block'; setTimeout(() => { el.style.display = 'none' }, 1500) }
load()
