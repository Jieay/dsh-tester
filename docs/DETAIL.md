# 测试工程师角色（@jieay/dsh-tester）

## 它解决什么问题

后端接口正常、单元测试全绿，前端页面却打不开、白屏、按钮点了没反应、列表一条数据都不显示。
这类问题只有**真实浏览器**能发现：它需要执行 JavaScript、等组件挂载、看网络请求、看 console。

这个 bundle 提供三样东西：

1. **测试工程师预设角色**（会话创建时可选）：自带测试方法论、真实浏览器工具和报告规范。
2. **可委派的测试子代理** `tester_subagent`：任何会话都能把测试任务交给这个角色，跑完拿回带证据的结论。
3. **两个真实浏览器工具**：`web_audit` 和 `web_flow`。

## 技能（教程提示词）

`skill.js` 通过 `ctx.skills.register()` 注册技能 `frontend-verify-rules`，正文放在
`skills/frontend-verify-rules.md`（真实文件，不内联），内容教 Agent 如何检查并补写项目的
`AGENTS.md` 前端验证约定。

**为什么用 Skill 而不是斜杠命令**（实测结论）：

| 机制 | 能否驱动模型行动 |
| --- | --- |
| 命令 handler 返回 `{kind, text}` | 不能。文本只进 UI 通知（`conversation.input.notify`），不进模型上下文 |
| 命令操作领域服务（`ctx.goals.create` 等） | 能，但那是改状态，不是发提示词 |
| `ctx.skills.register()` + `tool-skill` | 能。模型按 `description` 路由，加载后照着 `content` 执行 |

`SkillRegistration` 必填 `name`（kebab-case）、`description`（路由依据）、`content`（正文）；
`whenToUse` 补充路由提示，`invocation` 省略表示模型与用户都可调用。

设计取舍：**规则由 Agent 按项目实际判断，不由脚本生成**。脚本只能覆盖 package.json /
vite.config 这类固定形态，遇到路由约定、登录方式、子应用结构就会写错；而错的约定会被后续
每个会话读取并遵守，比没有约定更糟。

## 三个工具

`web_query` 用于**先看清 DOM 再写流程**，避免盲猜选择器：

| 模式 | 输入 | 输出 |
| --- | --- | --- |
| selector | `selector` | 各 frame 命中数 + 元素明细 |
| text | `text` | 最深的匹配元素 + 可直接用的选择器 |
| interactive | 都不传 | 链接/按钮/输入框/表头轮廓 |

实现要点：

- 选择器候选按「id → 唯一属性 → 唯一 class → :nth-of-type 路径（校验唯一）→ `text="..."`」生成，
  **必须校验本文档内唯一**，否则调用方 `.first()` 会点错元素（实测点错链接、页面跳走）。
- 文本查询排除 `script`/`style` 等非渲染元素且要求可见，否则源码里的字词会淹没结果。
- 每个结果带 `frame` 序号，复用到 `web_flow` 时传 `frame: N` 精确限定。

## 两个工具

### `web_audit` — 页面审计

在一个真实的 Chromium 里打开一组页面，逐页返回：

| 证据 | 说明 |
| --- | --- |
| 主文档 HTTP 状态 | 4xx/5xx 直接是路由或代理配置问题 |
| 渲染判定 | **白屏**（正文少于 20 字且根容器无子节点）、**框架错误覆盖层**（Vite / Next / Nuxt / Angular）；正文统计包含所有子 frame |
| `console.error` | 往往是唯一可见的故障症状 |
| 未捕获异常 | 通常意味着应用根本没挂载起来 |
| 请求失败 | DNS、TLS、CORS、abort |
| HTTP ≥ 400 | 包括失败的后端调用 |
| 截图 | 每个页面一张，人可以复核 |

需要登录时传 `setupSteps`（例如填账号、点登录），之后的审计会在**同一个浏览器会话**里进行，cookie 和 storage 都保留。

### `web_flow` — 声明式用户旅程

按顺序执行一串步骤，逐步报告通过/失败：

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

支持的动作：`goto`、`reload`、`click`、`dblclick`、`fill`、`press`、`select`、`hover`、`wait`、
`waitFor`、`expectVisible`、`expectHidden`、`expectText`、`expectValue`、`expectUrl`、
`expectNoErrors`、`screenshot`。

失败时自动截图并保留当时的页面证据，不会因为一步失败就丢掉整个报告。

iframe 说明：服务端渲染应用常把业务界面装在 iframe 里。`web_flow` 的选择器会跨 frame 查找，
`expectText` 不带 target 时汇总所有 frame 的文本。但**跨域 iframe** 仍不可操作（浏览器安全限制）。

选择器说明：`target` 就是 Playwright 选择器，`#id`、`.class`、`role=button[name="登录"]`、
`button:has-text("登录")` 都可以。注意 `text=登录` 可能命中标题而不是按钮，点击类操作优先用
`role=` 或 `:has-text()`。

## 用法

### 作为会话角色

新建会话时选择「测试工程师」。

### 从任意会话委派

主会话里让 Agent 调用 `tester_subagent`，它会以测试工程师角色另起一个子代理执行，并把结果回报。

### 直接调用工具

测试工程师角色下的 Agent 可以直接调用 `web_audit` / `web_flow`。

### 交互验收口径

测试计划对交互控件写清「操作 → 界面反馈 → 业务结果」；替换旧控件先记录触发基线。
筛选/保存/删除必须断业务结果，触发语义未定义时标未验证，不默认通过。
`expectOnScreen` 在 `expectVisible` 之上检查视口交集、overflow 裁剪和 elementFromPoint 遮挡，
用于下拉/弹层/模态框；DOM 打开但截图看不到仍判失败。click 明细标注 Playwright locator，和 script 区分。
`click` 可传 `recordPoint: true` 记录视口坐标；禁止为解锁 script 故意写失败断言，坐标不代替 expectOnScreen。
`script` 的 `code` 可以是函数体或一个函数（`async ({ page, frame, expect }) => { ... }`），两种写法都真正执行；返回值进该步说明，不写 `return` 只有 `script xxx done`。
传了 `projectDir` 时，脚本里 `page.screenshot({ path })` 写 `/tmp` 或相对路径会被拒绝。
已有计划也先做缺口审查再执行。keepSession 仅在 flow 间复用，任务结束用 closeSession 显式清理；5 分钟 idle 是兜底。

### 经验检索与修订

`web_knowledge` 的经验根是 `projectDir/.dsh-tester/knowledge/`。`read` 按 URL/slug 读取；
`search` 按控件名、症状或报错关键词跨正式经验文件检索，返回具体条目、级别和验证版本，
即时扫描，不维护索引文件，也不检索 inbox。
`read` 另返回 `projectSetup`（missing/partial/ready + 缺项），只读启发式检查 AGENTS.md，
不自动修改、不阻塞测试；需要初始化时加载 `frontend-verify-rules`，写规则前必须确认。

测试角色用 `propose` 登记；主 agent 用 `inbox` → `write` → `resolve` 处理。
write 沿用 inbox 的 `level`；同一 slug + 同标题更新原条目，标题改过用 `replaceTitle`。
读取可传 `currentVersion`，旧版本仅标「未在当前版本复验」，不自动判失效。

## 产物位置

插件在项目根目录下只创建一个 `.dsh-tester/` 目录，按用途分类存放：

```text
.dsh-tester/
└── test-reports/
    └── <日期>_<时间>_<audit|flow>/
        ├── report.md                          可直接阅读的报告（内嵌截图）
        ├── audit.json                         完整结构化证据
        └── <host>_<path>_<query>_<hash>.png   每页一张截图
```

每次运行一个独立文件夹，不会覆盖历史结果。`report.md` 里的截图使用相对路径，
所以整个文件夹可以单独移动、归档或提交进工单，不会失效。**只把 `.dsh-tester/test-reports/` 加入 gitignore**；
`knowledge/` 是项目经验资产，需要提交，不能整体忽略 `.dsh-tester/`。截图文件名包含完整路由（含 query），
同名路径的页面不会互相覆盖。
每份报告末尾都会给出证据目录的绝对路径。

## 浏览器依赖

- 依赖 `playwright-core`（安装时自动装，**不会**下载浏览器）。
- 启动顺序：插件配置的 `channel` → 本机 **Google Chrome** → **Microsoft Edge** → Playwright 自带 Chromium。
- 所以只要本机装了 Chrome 或 Edge，就能直接跑，不需要 `npx playwright install`。

## 配置

在 `cordis.patch.yml` 里覆盖 `preset-tester` 的 `tester-tools` 行，或在设置里改插件配置：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `artifactsDir` | `.dsh-tester/test-reports` | 证据根目录，默认相对 `projectDir`（被测项目根），未传时才用会话工作目录。传了 `projectDir` 时，指向项目外的 `artifactsDir`（如 `/tmp`）会被拒绝且不写文件；要写到项目外就不传 `projectDir` |
| `channel` | 自动 | 优先使用的浏览器通道，如 `chrome`、`msedge`、`chromium` |
| `headless` | `true` | 无头运行；想看它真的在点页面就设为 `false` |
| `settleMs` | `1200` | 每次导航后等待客户端渲染的静默期 |

单次调用也可以传 `channel`、`headless`、`settleMs`、`timeoutMs` 覆盖默认值。

## 已知限制

- 只测 Chromium 系浏览器；Firefox / WebKit 没有接。
- 目前没有跨调用共享登录态（`storageState`）。每次调用要重新登录，用 `setupSteps` 表达。
- `web_audit` 单次最多审计 25 个页面，超出的会被丢弃。
- 白屏判定是启发式的：顶层文档与所有子 frame 的正文合计少于 20 字、且根容器无子节点才判白屏；
  纯图形页面（canvas、图表）仍需人工确认。
- 跨域 iframe 读不到正文，此时只按顶层文档判定，并在 `framesUnreadable` 中记录。
- 「跳到登录页」的判定基于 URL 关键词（login / signin / passport / sso / auth）。自定义登录路径
  若不包含这些词，会漏判；此时看 `finalUrl` 与请求地址是否一致。
- `setupSteps` 不会自动验证登录是否成功。它只按你写的步骤执行，最后一步如果恒成立，
  审计就会在未登录状态下继续跑。
- 无头模式下列出的是证据而非视觉效果；关键页面建议看截图或临时用 `headless: false` 复核。

## 开发与修改（给维护者）

从 npm 安装时，包是真的落在 profile 的 `node_modules` 里，依赖正常解析。
如果改成从工作区目录用 `link:` 方式装（本地开发时常见），会多一条硬约束：

1. **不要从 `@deepseek-ai/*` 导入任何东西。** `link:` 安装的包被 Node 按真实路径解析，
   而真实路径向上找不到 dsh 的 `node_modules`，导入会在激活时报
   `tester-tools (@jieay/dsh-tester): never started`。
   工具的参数/输出 JSON Schema 因此预编译在 `lib/schemas.json`——这条规则对 npm 安装同样成立，
   所以任何情况下都不要改成运行时 `import` 官方包。
2. **改了 `cordis.patch.yml` 后要 `remove_bundle` 再 `install_bundle`。**
   重复 `install_bundle` 会返回 `already-installed` 而不重新应用补丁；
   只改 `index.js` 也建议走一遍，确保加载的是新的模块版本。

`tester_subagent` 的 `maxDepth` 语义是「允许的子代理深度」：主会话处于深度 0，
所以必须 `maxDepth: 1` 才能委派一层；写 `0` 会让这个工具谁都调不动。

## 版本与发布

- 版本号遵循语义化版本；DSH 通过 `engines.dsh` 判断兼容性，不满足时拒绝安装或升级。
- 每次发布：更新 `CHANGELOG.md` → 改 `package.json` 版本 → `pnpm check && pnpm test`
  → 打 tag（`v0.2.0`）→ 推送 tag 自动建 GitHub Release → `npm publish --access public`。
- 因为发布在 npm 上且带语义化版本，DSH 的插件页能列出新版本并原地升级；
  而以 git 提交号安装的副本没有版本列表，只能手动改 commit。