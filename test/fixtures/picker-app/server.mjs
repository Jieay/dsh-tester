import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const ROOT = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT ?? 4791)
const TASKS = Array.from({ length: 24 }, (_, i) => ({
  id: i + 1, title: `任务-${String(i + 1).padStart(2, '0')}`,
  status: ['todo', 'doing', 'done'][i % 3], priority: ['P0', 'P1', 'P2'][i % 3],
}))
createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  if (url.pathname === '/api/tasks') {
    const st = url.searchParams.get('status') ?? ''
    const pr = url.searchParams.get('priority') ?? ''
    const rows = TASKS.filter((t) => (!st || t.status === st) && (!pr || t.priority === pr))
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ items: rows, total: rows.length }))
  }
  const file = join(ROOT, url.pathname === '/' ? '/src/index.html' : url.pathname)
  if (!existsSync(file)) { res.writeHead(404); return res.end('not found') }
  const ext = file.slice(file.lastIndexOf('.'))
  res.writeHead(200, { 'content-type': { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }[ext] ?? 'text/plain' })
  res.end(readFileSync(file))
}).listen(PORT, '127.0.0.1', () => console.log(`picker-app on http://127.0.0.1:${PORT}/`))
