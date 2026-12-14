# dsh-tester

> 给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 用的测试工程师角色：一个预设角色、一个可委派的测试子代理、一组真实浏览器工具和一套项目级测试经验库，专门抓「接口测试都过、前端页面却不能用」这类问题。

[![CI](https://github.com/Jieay/dsh-tester/actions/workflows/ci.yml/badge.svg)](https://github.com/Jieay/dsh-tester/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@jieay/dsh-tester)](https://www.npmjs.com/package/@jieay/dsh-tester)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## 它解决什么问题

接口测试通过、单元测试全绿，页面却依然不能用：白屏、按钮点了没反应、列表一条数据都不显示。

这些问题在后端测试里**一个都不会暴露**。只有真实浏览器加载页面、执行完 JavaScript，你才能看到到底发生了什么——console 报错、未捕获异常、失败请求、HTTP 4xx/5xx，以及页面究竟有没有渲染出来。

这个 bundle 就是把这件事交给会话里的一个测试角色，并且让它知道拿到证据后该怎么下结论。

## 包含什么

| 部件 | 作用 |
| --- | --- |
| `tester` 预设角色 | 会话角色：测试方法论、浏览器工具、证据先行的汇报规范。直接对话时是**测试负责人**，被委派时是**执行者** |
| `tester_subagent` 工具 | 任意会话都能把测试任务派给这个角色，跑完带回结论 |
| `web_audit` 工具 | 审计一组页面：渲染判定、console、页面异常、网络、HTTP 状态、截图 |
| `web_flow` 工具 | 执行一条声明的用户旅程（填表、点击、断言），逐步报通过/失败 |
| `web_query` 工具 | 查真实 DOM 结构，返回可直接用的选择器和 frame 序号 |
| `web_status` 工具 | 查看缓存的浏览器会话谁在跑、跑了多久（仅测试角色可用） |
| `web_knowledge` 工具 | 读、检索、沉淀**项目级**测试经验；标准模式的主 agent 也能直接调用 |
| `test-design-methods` 技能 | 测试方法论：理解 → 计划 → 执行 → 报告 |
| `frontend-verify-rules` 技能 | 为项目调查并补写 `AGENTS.md` 的前端验证约定 |

## 安装

在 DeepSeek Harness 的 Web 侧边栏打开 **Plugins**，选择 **Add plugin**，安装 `@jieay/dsh-tester`。通过插件管理器添加 bundle 会同时完成「装包」和「选中 bundle」两件事，安装后默认启用。

也可以让 Agent 代做：直接要求它安装 bundle `@jieay/dsh-tester`（它会调用 `plugin_manager` 的 `install_bundle`）。

> `dsh plugin --profile web add @jieay/dsh-tester` 只是通过 pnpm 装**包**，**不会**选中 bundle。只有在你随后自己去 **Plugins** 里启用 bundle 时才该用它。

然后新建会话，在角色里选 **测试工程师 / Tester**；或者从任意会话用 `tester_subagent` 委派给它。

**直接选择测试工程师时，它是测试负责人**：先理解和出计划，再派 `tester_subagent` 执行，
最后检查结果、处理经验并向你交付完整报告；被委派时它才是亲自跑浏览器的执行者。
这样直接对话和标准模式都有独立的编排与收尾，不会「跑完截图就停」。

装好之后，**普通编码会话也会自动知道什么时候该用它**：这个 bundle 会在所有会话的系统提示里
加一小段「前端验证」规则——改完前端要委派真实浏览器验证、不能用 curl 代替、委派时要写清
目标地址/页面/登录方式、报告里出现「跳到登录页」就算本次无效。这样不需要你每次手动提醒
DSH 去测前端。

### 升级

因为发布在 npm 上并遵循语义化版本，DeepSeek Harness 能列出并应用新版本：插件页会显示更新的版本并原地升级，升级前先校验 `engines.dsh` 兼容性。以 git 提交号固定安装的副本没有版本列表，所以想要「一键升级」就用 npm 包。

## 快速上手

让测试角色审计页面：

```text
用 web_audit 审计 http://127.0.0.1:5173 的 / /orders /orders/new 三个页面
```

或者跑一条用户旅程：

```js
web_flow({
  url: 'http://127.0.0.1:5173/login',
  steps: [
    { action: 'fill', target: '#username', value: 'alice' },
    { action: 'fill', target: '#password', value: 'secret' },
    { action: 'click', target: 'role=button[name="登录"]' },
    { action: 'expectUrl', contains: '/dashboard' },
    { action: 'expectText', text: '订单列表' },
  ],
})
```

`web_audit` 对每个页面返回：主文档状态码、实际落点 `finalUrl`、标题、`ok`、是否白屏（`whiteScreen`）、
是否为「服务端返回空文档」（`emptyDocument`）、是否跳到登录页（`redirectedToLogin`）、命中的框架错误覆盖层、
console 错误、页面异常、失败请求、HTTP ≥ 400 的响应、截图路径，以及被截断的证据条数。

「空文档」只留给服务端确实什么都没给的页面：响应体极小、白屏，且没有未捕获异常和脚本加载失败。
入口脚本 404 或运行时报错造成的白屏仍是「白屏」，报告不会把它归因成 URL/参数不对。

### 先查 DOM 再写流程：`web_query`

写 `web_flow` 之前先问「这个页面真实的结构是什么」，不要凭截图猜选择器。

```text
web_query(url: "http://127.0.0.1:5173/orders", text: "新建")
→ 命中 1 处：button | 选择器 `text="新建"` | frame 0 | 可见
```

三种用法：

| 参数 | 返回 |
| --- | --- |
| `selector` | 该选择器在各 frame 里命中多少、命中什么元素 |
| `text` | 含该文本的元素 + **可直接放进 `target` 的选择器** |
| 都不传 | 页面可交互元素轮廓（链接、按钮、输入框、表头），用来发现选择器 |

为什么需要它：真实任务日志里，测试员只能看着截图猜 DOM。猜 `[data-type="dtable"]` 这种
写法每次都要等 15 秒超时才失败——7 个子任务、33 次浏览器调用里大量时间耗在这里，
同一个页面验了 6 轮。

返回结果里每个元素都有 `frame` 字段。**复用到 `web_flow` 时带上 `frame: N`**，否则可能在
主文档命中同结构的别的元素而点错——实测踩过：点到别的链接，页面直接跳走。

### 流程测试的截图策略

`web_flow` 以前只在结束时截一张，失败时那张还叫 `failed-step-N.png`——一张图既说明不了
「哪一步出问题」，失败时又容易被误当成流程跑完的证据。现在改成：

| 时机 | 是否截图 | 文件名 |
| --- | --- | --- |
| 动作步骤（点击/跳转/填表/按键…） | 成功和失败都截 | `step-NN-<动作>.png` |
| 断言步骤（expectText/expectUrl…） | **只在失败时**截 | `step-NN-<动作>-failed.png` |
| 流程结束 | 无失败时截一张 | `final.png`；有失败时直接沿用失败步骤的 `step-NN-<动作>-failed.png`，不另拍 |

断言成功时不截图，是因为画面和上一步完全一样——那是噪音；但断言失败时必须截，
那正是需要证据的时刻。

**截图前会等页面稳定**，不是固定睡一小会儿。实测：点完禅道的「BI」菜单，主文档立刻是
load 状态，但正文在 iframe 里还要加载，固定等 350ms 截出来的是空白转场图（27KB）；
改成轮询「所有 frame 的正文长度」直到连续两次不再变化，截到的才是渲染完成的页面（147KB）。

报告里这张图也不再一律叫「最终截图」：全部通过时标「最终状态」，有失败时标
「失败现场（第 N 步 xxx）」。

> **`setupSteps` 必须以真实验证结尾。** 只写 `waitFor body` 这类恒成立的等待，登录还没完成就导航走了，
> 审计会在未登录状态下跑完，把登录页当业务页报「通过」。用 `expectUrl` 指向登录后的地址最稳妥；
> 一旦报告里出现「跳到登录页」，说明这次审计无效。`web_flow` 返回每一步的通过/失败，加上同样的页面证据和失败截图。

插件在**项目根目录**下只占用一个 `.dsh-tester/` 文件夹，经验和证据分开放，不会把项目目录搅乱：

```text
<项目目录>/
└── .dsh-tester/
    ├── knowledge/                              ← 项目测试经验，要提交
    │   ├── story-view.md
    │   └── inbox.md                            ← 待确认的经验提议
    └── test-reports/                           ← 证据，不提交
        ├── 2026-12-04_13-44-20_audit/
        │   ├── report.md                       ← 可直接阅读的报告
        │   ├── audit.json                      ← 完整结构化证据
        │   └── 192.168.192.25_index.php_m_my_f_index_98db71.png
        ├── 2026-12-09_18-02-20_flow_筛选按钮点击与展开/   ← 传了 name，目录名带用例名
        │   ├── report.md
        │   ├── flow.json
        │   ├── step-00-click.png               ← 每个动作步骤各一张
        │   └── final.png                       ← 通过时的最终状态
        └── 2026-12-09_18-02-20_query_侦察DOM/
            ├── query.json
            └── page.png
```

文件夹名是「本地开始时间 + 测试类型」（传了 `name` 再加用例名），截图文件名包含该页面的完整路由（含 query），所以
`index.php?m=my&f=index` 和 `index.php?m=bug&f=browse` 不会互相覆盖。

**每次运行都会写一份 `report.md`**：结论表格、失败页面证据、以及内嵌的截图（相对路径，
在 VSCode、Typora 或代码托管页面上可以直接预览）。不打开 DSH 也能翻历史报告，
需要归档时把某个文件夹整个提交或附到工单里即可。

## 交互验收口径

替换既有控件时保留旧交互基线；每个控件按「操作 → 界面反馈 → 业务结果」验收。
筛选/保存/删除不能只验弹层和文案，还要验 URL、列表、请求或落库。触发语义未定义时标未验证，
不能自行假定「再点搜索」后给完整通过。
下拉、弹层、模态框打开后还要用 `expectOnScreen`（视口交集、祖先裁剪、遮挡命中）并核对截图；
`expectVisible` 的非空盒模型不等于用户实际可见。
点击坐标明细用 `click` + `recordPoint: true`，不要故意制造失败解锁 script；坐标不代替视觉断言。
即使主 agent 已给计划，执行前也要审查业务结果、视觉、状态转换、字段边界和触发语义；keepSession 任务收尾显式 closeSession。
`script` 步骤的代码写成函数体或 `async ({ page }) => { ... }` 都会真正执行；返回值成为该步说明，所以要写 `return`，否则只有 `script xxx done`。
脚本里 `page.screenshot({ path })` 必须是项目内的绝对路径——传了 `projectDir` 时，`/tmp` 或相对路径会被拒绝。

## 项目测试经验

经验与截图分开放，都在**被测项目根**下：`knowledge/` 是项目资产、要提交；`test-reports/` 不入库。
`web_knowledge` 支持：

- `read`：按 URL / slug 读对应页面经验；`search`：按控件名、症状或报错关键词跨正式经验文件检索；
- `read` 还返回只读 `projectSetup`：提示 AGENTS.md 验证约定是否可能缺失；不自动写文件、不阻塞测试，初始化需加载 `frontend-verify-rules` 并在写入前确认；
- `propose`：测试角色登记待确认提议；主 agent 用 `inbox` 查看，确认后 `write` 再 `resolve`；
- `level`：`high` 表示高复用，读取时排前；写入时沿用 inbox 级别；
- 同一 slug + 同标题更新原条目，标题改过可传 `replaceTitle`；
- `read` / `search` 可传 `currentVersion`，旧版本只标「未在当前版本复验」，不自动判失效；
- `search` 即时扫描正式经验文件，不维护索引文件，也不把 inbox 当经验。

## 浏览器依赖

唯一依赖是 `playwright-core`，所以安装这个插件**不会下载任何浏览器**。浏览器在调用时才确定，顺序是：

1. 插件配置或工具参数里指定的 `channel`；
2. 你安装的 **Google Chrome**；
3. **Microsoft Edge**；
4. `playwright` 已经在磁盘上的 Chromium。

只要本机装了 Chrome 或 Edge 就能直接跑，不需要额外配置。三者都没有时，执行 `npx playwright install chromium`。

## 配置

改 `cordis.patch.yml` 里 `preset-tester` 下的 `tester-tools` 行，或者在单次调用里传参：

| 配置 | 默认 | 含义 |
| --- | --- | --- |
| `artifactsDir` | `.dsh-tester/test-reports` | 证据根目录，默认相对 **`projectDir`（被测项目根）**，未传时才用会话工作目录。**传了 `projectDir` 时，指向项目外的 `artifactsDir`（如 `/tmp`）会被拒绝**，不产生任何文件；确实要写到项目外就不要传 `projectDir`。汇总报告也放项目根 |
| `channel` | 自动 | 优先使用的浏览器通道：`chrome`、`chrome-beta`、`msedge`、`chromium` |
| `headless` | `true` | 无头运行；设为 `false` 可以看它真的在点页面 |
| `settleMs` | `1200` | 每次导航后等待客户端渲染的静默期 |

单次调用可以覆盖 `channel`、`headless`、`settleMs`、`timeoutMs`。

## 选择器注意

`target` 是 Playwright 选择器：`#id`、`.class`、`role=button[name="登录"]`、`button:has-text("登录")`。点击类操作优先用 `role=`——单独写 `text=登录` 可能命中标题而不是按钮。

## 开发

```bash
git clone https://github.com/Jieay/dsh-tester.git
cd dsh-tester
pnpm install
pnpm test     # 启动本地夹具服务，在真实浏览器里跑全部工具
```

测试针对 `test/fixture.mjs`——一个故意做坏的迷你应用（一个正常页面、一个抛错导致白屏的页面、一个接口返回 500 的页面、一个登录表单，以及 iframe 外壳、被裁剪/遮挡的浮层等）。CI 每次推送都跑同一套。

常用命令都封在 `Makefile` 里（`make help` 查看）：

```bash
make check          # 语法 + 测试 + 发布前预检
make release        # 检查 → 发 npm → 真实安装验证
make install        # 重装到本机 DSH
```

发布流程由 `scripts/publish.mjs` 逐步真实验证——token 过期、`PUT 202` 还在处理、
tarball 不一致这些坑它都替你拦住了，详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

### 两条硬规则

本项目的定位是「前端必须用真实浏览器验证」：

1. **禁止用 curl / wget / HTTP 请求代替浏览器检查。** 服务端返回 200 而页面白屏、JS 报错、按钮无响应
   的情况非常常见——HTTP 状态码不能证明前端可用。只读取证可以用 HTTP 请求，但不能据此得结论。
2. **每次前端测试必须留截图。** 这是判断「页面到底长什么样」的唯一可靠证据。

### 让 DSH 自己配好项目规则：`frontend-verify-rules` 技能

安装后自带一个技能 `frontend-verify-rules`。它的作用不是替你把规则写死，而是**教 DSH 怎么判断**：

1. 先读项目里已有的 `AGENTS.md`，看是否已经有前端验证约定（按语义判断，不只看关键词）；
2. 如果没有，**先调查这个项目**——技术栈、启动命令、dev 端口、主要路由、是否需要登录、
   凭据变量名（只读 `.env` 的键名，不读值）；
3. 然后按调查结果写一节 `## 前端验证`，而不是套模板；
4. 写完读回来确认：新节存在、原有内容没丢、没有凭据明文。

为什么要这样做：**每个项目的技术栈、端口、路由、登录方式都不一样**，一份固定模板
写出来的约定往往是错的——比如把端口写成 5173 而项目实际跑在 8888，或者凭猜测的 URL
去测试，得到的是空页面和「白屏」误判。

怎么触发：

- 直接说「给这个项目配好前端测试规则」「补一份 AGENTS.md 约定」；
- 或者 DSH 要在一个前端项目里宣称改动完成、但不确定有没有验证要求时，会自己加载它；
- 或者 `web_knowledge read` 返回的 `projectSetup` 是 `missing` / `partial` 时（只是提示，写 `AGENTS.md` 前仍要你确认）。

技能正文在仓库的 [`skills/frontend-verify-rules.md`](skills/frontend-verify-rules.md)，
你可以直接读、直接改——它就是一段给人看也写给模型看的教程。

> 为什么不做成斜杠命令：DSH 的命令只能返回文本给人看（`{kind, text}`），
> 既不进模型上下文也不开启新对话，无法让 Agent「读教程然后自己动手」。
> `/goal`、`/compact` 之所以有效，是因为它们直接操作领域服务，而不是给模型发提示。
> 「教程提示词」在 DSH 里的正确形态就是 Skill。

### 项目级兜底：AGENTS.md 模板（手动方式）

插件会在所有会话的系统提示里加一条「前端验证」规则，但全局提示可能被更具体的目标冲淡。
如果要**确保**某个前端项目每次都验证，把这个模板放进项目根目录：

```bash
cp <本仓库>/templates/AGENTS.template.md <你的前端项目>/AGENTS.md
```

然后按文件里的 `<>` 占位填三项：目标地址、要覆盖的页面/旅程、凭据从哪个环境变量读。
项目已知有 `AGENTS.md` 时把「前端验证」一节合并进去，不要整体覆盖。

模板末尾还附了一段**精简版**（6 行），上下文预算紧的时候用它。

> 文件在仓库里叫 `AGENTS.template.md` 而不是 `AGENTS.md`，是为了避免它自己被 DSH
> 当成该目录的项目指令加载——DSH 会自动读取任意子目录下的 `AGENTS.md`。

### 真实项目冒烟脚本

仓库里带了一个针对禅道的回归脚本，用来在真实系统上验证插件本身：

```bash
ZENTAO_ACCOUNT=xiaoming ZENTAO_PASSWORD=*** pnpm smoke:zentao
```

它会用真实浏览器登录 → **从左侧导航自动发现页面**（不猜 URL）→ 全量审计 →
打印每个页面的结论，并在 `.dsh-tester/test-reports/<时间>_audit/` 留下截图、`audit.json` 和 `report.md`。
全部通过退出码为 0，有失败页面为 1，登录失败为 2，可以直接接进 CI 或本地回归。

可选环境变量：`ZENTAO_BASE`（站点地址）、`ZENTAO_LIMIT`（最多审几页）、`ZENTAO_CHANNEL`（浏览器通道）。

凭据只从环境变量读取，不写进任何文件。

### 两条必须知道的约束

1. **插件不导入任何 `@deepseek-ai/*`。** 以 `link:` 方式安装的工作区 bundle，Node 会按真实路径解析，`@deepseek-ai/*` 无法解析，激活时报 `tester-tools ...: never started`。工具 schema 因此预编译在 `lib/schemas.json`，改动时直接维护这个文件，不要指望运行时 `import`。
2. **改了运行时代码需要重装才生效。** 修改 `cordis.patch.yml`、`index.js`、`usage.js`、`skill.js` 或 `skills/*.md` 后，要执行 `plugin_manager` 的 `remove_bundle` 再 `install_bundle`——重复 `install_bundle` 只会返回 `already-installed`，不会重新应用补丁。重装后用一次最小调用确认行为：返回 `restart-required`，或出现 `does not provide an export named …`，说明进程里还是旧模块，重启 DSH。

完整行为与限制见 [docs/DETAIL.md](docs/DETAIL.md)。

## 参与贡献

欢迎提 Issue 和 PR——请先看 [CONTRIBUTING.md](CONTRIBUTING.md) 和[行为准则](CODE_OF_CONDUCT.md)。

## 许可证

[MIT](LICENSE) © 2026 Jieay