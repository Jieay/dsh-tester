const $ = (id) => document.getElementById(id)
$('form').addEventListener('submit', async (e) => {
  e.preventDefault()
  $('error').textContent = ''
  const title = $('title').value.trim()
  if (title.length > 50) { $('error').textContent = '标题不能超过 50 字'; return }
  const res = await fetch('/api/tickets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, description: $('desc').value, priority: $('priority').value, assignee: $('assignee').value || undefined }),
  })
  if (res.status === 201) { location.href = '/src/pages/index.html'; return }
  const err = await res.json()
  $('error').textContent = err.error
})
