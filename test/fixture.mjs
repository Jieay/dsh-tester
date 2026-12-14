/**
 * The fixture app the test suite audits.
 *
 * Every route exists to trigger one failure mode the tools must detect, so the
 * tests assert behaviour rather than "it did not throw":
 *
 *   GET /        a healthy page
 *   GET /broken  a page whose script throws before the root renders (blank screen)
 *   GET /empty   a tiny HTML document the server really sent without content
 *   GET /spa-entry-404  an SPA shell whose entry script is missing (404), so the app never mounts
 *   GET /api500  a page that calls an API returning 500
 *   GET /login   a login form that reports success in-page
 *   GET /api/ok     200 JSON
 *   GET /api/fail   500 JSON
 * @module dsh-tester/test/fixture
 */

import { createServer } from 'node:http'

const html = (body) => `<!doctype html>
<html lang="zh">
<head><meta charset="utf-8"><title>fixture</title></head>
<body>${body}</body>
</html>`

/** The fixture routes, keyed by path. */
const ROUTES = {
  '/api/ok': (response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true}')
  },
  '/api/fail': (response) => {
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end('{"error":"boom"}')
  },
  '/': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`
      <div id="app"><h1>订单列表</h1><ul><li>订单 A</li></ul></div>
      <!-- 和真实后台一致：右上角显示当前登录账号，工具靠它判断「现在是谁」。账号存在 cookie 里，
           和 keepSession 复用的东西是同一个：登录态 = cookie。 -->
      <span class="user-name"></span>
      <script>
        {
          const m = document.cookie.match(/(?:^|;\s*)fixture_user=([^;]*)/)
          document.querySelector('.user-name').textContent = m ? decodeURIComponent(m[1]) : ''
        }
        fetch('/api/ok').then((r) => r.json()).then((d) => {
          document.getElementById('app').dataset.ok = String(d.ok)
        })
      </script>`))
  },
  // 带真实结构（表头、按钮、输入框）的页面，用于 DOM 查询测试。
  '/dom': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`
      <div id="app">
        <table class="grid"><thead><tr>
          <th class="header-cell" data-col="id">ID</th>
          <th class="header-cell" data-col="title">标题</th>
        </tr></thead><tbody><tr><td>1</td><td>一个测试标题</td></tr></tbody></table>
        <button id="create-btn">新建</button>
        <button class="dup">重复</button>
        <button class="dup">重复</button>
        <input name="keyword" placeholder="搜索">
      </div>`))
  },
  '/visual-clipped': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`<style>
      .bar{position:relative;height:40px;overflow:hidden;background:#eee}
      .pop{position:absolute;top:100%;left:0;width:180px;height:80px;background:white}
    </style><div class="bar"><button>优先级</button><div class="pop"><button class="it">紧急</button></div></div>`))
  },
  '/visual-covered': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`<style>
      .pop{position:absolute;top:80px;left:40px;width:180px;height:80px;background:white}
      .cover{position:fixed;inset:0;z-index:10;background:transparent}
    </style><div class="pop"><button class="it">被遮住的选项</button></div><div class="cover"></div>`))
  },
  '/visual-ok': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`<style>
      .bar{position:relative;height:40px;overflow:visible;background:#eee}
      .pop{position:absolute;top:100%;left:0;width:180px;height:80px;background:white;border:1px solid}
    </style><div class="bar"><button id="open" onclick="document.querySelector('.pop').hidden=false">优先级</button>
      <div class="pop" hidden><button class="it">紧急</button></div></div>`))
  },
  '/broken': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`<div id="app"></div><script>undefinedFunction()</script>`))
  },
  // 真正的空文档：服务端回了几乎为空的 HTML（路由猜错 / 缺上下文参数时的典型回应）。
  '/empty': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><html><head></head><body></body></html>')
  },
  // 极小文档 + 一个加载失败的样式表：没有脚本参与，仍算空文档，但报告不能一口咬定「不是前端问题」。
  '/empty-missing-css': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><html><head><link rel="stylesheet" href="/missing.css"></head><body></body></html>')
  },
  // 单页应用外壳：HTML 本身很小且正常，但入口脚本 404，应用根本没机会挂载。
  '/spa-entry-404': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html('<div id="app"></div><script type="module" src="/assets/missing-entry.js"></script>'))
  },
  '/api500': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`
      <div id="app"><h1>数据页</h1><p>加载中</p></div>
      <script>
        fetch('/api/fail').then((r) => { if (!r.ok) console.error('api failed', r.status) })
      </script>`))
  },
  // 外壳页：正文在 iframe 里，顶层只有导航文字（禅道这类服务端渲染应用的形态）。
  '/iframe-shell': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`
      <div id="app"><nav>导航</nav><iframe id="content" src="/iframe-inner" style="width:100%;height:400px"></iframe></div>`))
  },
  '/iframe-inner': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`<div id="app"><h1>iframe 里的真实内容</h1>
      <p>这一段文字只存在于子 frame 中，顶层文档看不到。</p>
      <button id="inner-action" onclick="document.getElementById('inner-result').textContent='iframe 内点击生效'">执行</button>
      <p id="inner-result"></p></div>`))
  },
  // 需要登录的页面：没有会话就 302 回登录页（模拟审计时登录态失效）。
  '/protected': (response) => {
    response.writeHead(302, { location: '/login' })
    response.end('')
  },
  // 页面正常渲染，但内部有一个请求失败：报告摘要里也要体现出来。
  '/request-failed': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    // 指向一个不会应答的端口：产生 requestfailed（网络层失败），而不是 404 响应。
    response.end(html(`<div id="app"><h1>页面正常</h1><p>正文完整，但有个子请求挂了。</p></div>
      <img src="http://127.0.0.1:1/missing.png" alt="">`))
  },
  '/login': (response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(html(`
      <div id="app">
        <h1>登录</h1>
        <form onsubmit="event.preventDefault();document.cookie='fixture_user='+encodeURIComponent(document.getElementById('user').value)+';path=/';document.getElementById('done').textContent='已登录'">
          <input id="user" placeholder="账号">
          <input id="pass" type="password" placeholder="密码">
          <button type="submit">登录</button>
          <p id="done"></p>
        </form>
      </div>`))
  },
}

const NOT_FOUND = (response) => {
  response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' })
  response.end(html('<h1>404</h1>'))
}

/**
 * Start the fixture app on an ephemeral port.
 * @returns {Promise<{baseUrl: string, close: () => Promise<void>}>} the running fixture.
 */
export async function startFixture() {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0]
    const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : NOT_FOUND
    route(response)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}