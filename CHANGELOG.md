# 更新日志

本文件记录所有值得说明的变更。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

## [0.4.1] - 2026-12-04

### 新增

- 提示规则里加上子代理**命名约定**：委派时传 `name`，用 `tester-` 加用途
  （如 `tester-login`），不要留默认的 `agent-1`。

### 关于名字冲突（查证结论，不是猜测）

读 `dsh-subagent/lib/types/names.js` 确认：

- 名字的**唯一性只在创建者自己范围内**：`taken()` 只查调用者 catalog，
  完整名是从 `lead` 起的斜杠路径（实测嵌套名为 `agent-10/agent-1`）。**不存在跨会话冲突**。
- 省略 `name` 时取该创建者下第一个空闲的 `agent-N`；所有委派工具共用这条计数。
- 显式名字须匹配 `^[a-z][a-z0-9-]{0,31}$` 且不能是 `lead`；同父下重名抛 `DUPLICATE_AGENT_NAME`。

所以加前缀解决的不是冲突，而是**可读性**：在主 agent 的子代理列表和对话记录里能一眼分出
「哪个是浏览器测试」。命名工具本身没有前缀配置项，只能通过提示规则约束模型传 `name`。

## [0.4.0] - 2026-12-04

### 修复（真实项目使用后反馈）

问题来自真实使用：`web_flow` 跑了 24 次，23 次只产出 1 张 `failed-step-N.png`，
用户反馈「截图基本是失败或者无用的，而且基本是 1 张截图」。查下来是四个独立原因：

- **一次流程只留一张图**，无法回答「哪一步把页面弄坏了」。现在每个动作步骤各留一张
  `step-NN-<动作>.png`；断言步骤只在失败时截（成功时与上一步画面相同，是噪音）。
- **截图截在页面稳定之前**。禅道点完导航菜单，主文档已是 load 状态，正文在 iframe 里还在加载，
  固定等 350ms 截到的是空白转场图（实测 27KB，正常应为 147KB）。现在截图前轮询所有 frame
  的正文长度，连续两次不变才截。
- **报告把失败截图标注成「最终截图」**。硬编码的图片说明，读者会把失败现场当成流程跑完的证据。
  现在通过时写「最终状态」，失败时写「失败现场（第 N 步 xxx）」。
- **`goto` 不接受相对地址**。模型很自然会写 `/index.php?m=biall&f=browse`，直接交给 Playwright
  会报 `Cannot navigate to invalid URL`（实测真实会话里就这样失败过）。现在按当前页面 origin
  或 `baseUrl` 解析成绝对地址。

另外两处加固：

- 截图在导航竞态下会「文件未写盘就抛错」。现在失败后先等页面 load 再重试一次，再失败才判失败。
- 流程执行中抛异常时，此前会留下一个**完全空的证据目录**（实测 27 次里有 1 次）。
  现在写入 `crash.png` + 一份说明异常的 `report.md` 再抛出。

### 变更

- `web_flow` 输出新增 `stepScreenshots`（带图步骤数）与每步的 `screenshot` 字段。
- 测试 19 → 23：动作步骤必有图、断言失败必有图、失败文案不得写「最终状态」、相对地址可解析。

## [0.3.1] - 2026-12-04

### 修复

- **技能注册漏了必填的 `source`，导致技能读不出来。** `SkillRegistration` 只省略
  `invocation` 与 `provider`，`source` 仍是必填（字符串 union，如 `bundled` / `runtime` /
  `project-agents`）。漏掉后技能会出现在目录里，但加载时报
  `loaded skill "frontend-verify-rules" source must be a string`。
  已补 `source: 'bundled'`，并加 `resourceBase`（指向包内 `skills/` 目录）让正文能解析相对资源；
  测试新增对 `source` 与 `resourceBase` 的断言。

> `v0.3.0` 是带此缺陷的 tag（未发布到 npm），由本版取代。

## [0.3.0] - 2026-12-04

### 变更（设计方向修正）

- **把「脚本写 AGENTS.md」改为「教程提示词技能」。** 0.2.0 的 `/tester-init` 命令会自己检测项目
  并生成固定结构的规则，但每个项目的技术栈、端口、路由、登录方式都不同，脚本写出的约定经常是
  错的——而错的约定会被后续每个会话读取并遵守，比没有约定更糟。现在改为技能
  `frontend-verify-rules`：教 Agent 先读已有约定、再调查项目实际结构、最后按实际情况写规则。
- 用 Skill 而非斜杠命令，是因为实测确认：命令 handler 只能返回 `{kind, text}` 给用户看，
  不进模型上下文、不开启新对话，无法驱动 Agent 行动；`/goal`、`/compact` 有效是因为它们
  直接操作领域服务，不是发提示词。
- 移除 `command.js`、`lib/agents-rule.js`、`./command` 导出与补丁行 `tester-init-command`；
  新增 `skill.js`、`skills/frontend-verify-rules.md`、`./skill` 导出与补丁行 `tester-verify-skill`。

### 变更

- 测试 23 → 19：删掉不再适用的检测/写入用例，新增技能注册与正文校验
  （路由描述、四条硬性判定、正文不含凭据明文）。

## [0.2.0] - 2026-12-04

### 新增

- **`/tester-init` 斜杠命令**：在任意项目里一条命令配好前端验证规则。它会检测当前项目
  （`package.json` 依赖与 scripts、`vite.config.*` 的 `port`、锁文件判断包管理器、
  `.env*` 的键名）并往 `AGENTS.md` 写入「前端验证」段落，自动填好目标地址、启动命令、
  技术栈、凭据变量名，剩下的路由与旅程留占位让你手填。
  - 幂等：已存在就不动，重复执行不产生第二份
  - `--check` 只检查、`--update` 刷新模板、`http://...` 手动指定地址
  - 段落用 `<!-- dsh-tester:begin/end -->` 包裹，`--update` 只替换标记之间，不动其他约定
  - **`.env` 只读键名，绝不读值**
- 新增 `lib/agents-rule.js`，把检测/生成/写入拆成可单测的纯逻辑。
- `command.js` 与 `./command` 子路径导出，补丁里新增 Host 层行 `tester-init-command`。

### 变更

- `pnpm check` 改为覆盖根目录全部 `.js`（此前只查 `index.js`，`command.js` 会被漏掉）。
- 测试 18 → 23。

## [0.1.12] - 2026-12-04

### 修复

- **截图假失败。** Playwright 偶发在导航竞态里「文件已写盘但仍抛错」，`capture()` 因此返回空值，
  `web_flow` 的截图步骤与 `setupSteps` 里的截图步骤被判失败——而磁盘上明明有图。
  0.1.4 把「截图失败」从静默通过改成硬失败后，这个偶发情况就变成了假失败。
  现在两次截图都失败后先检查磁盘：文件存在且非空就采信，不再谎报。
  实测来源：真实项目验证的子代理报告了 `screenshot failed: no file was written`，
  但同目录下该 PNG 完好可打开。

### 变更

- 测试 17 → 18：新增「已写盘的文件不应被判失败」的回归用例。

## [0.1.11] - 2026-12-04

### 变更

- `tester_subagent` 的 `maxDepth` 由 `1` 提到 `2`。此前只有主会话（深度 0）能委派测试，
  主会话派出的子代理和 Agent Teams 的 teammate（深度 1）都会被拒：
  `subagent depth 2 exceeds maxDepth 1`。于是用 Agent Teams 拆活时，teammate 改完前端
  自己无法验证，只能回报给主会话。提到 2 之后深度 0 与 1 都能委派一次。
  测试角色本身没有委派工具，因此不会出现 tester 套 tester 的链式调用。

## [0.1.10] - 2026-12-04

### 新增

- **让普通编码会话自动知道要用测试角色（`usage.js`，Host 层插件）。**
  此前 `tester_subagent` 的工具描述来自通用委派工具文案（"Delegate a self-contained task to
  a subagent…"），模型只会把它当成又一个子代理，不会主动用于前端验证——实测确认过。
  现在 bundle 会在所有会话的系统提示里追加一段「前端验证」规则：改完前端必须委派真实浏览器验证、
  不能用 curl 代替、委派时写清目标地址/页面/登录方式、报告出现「跳到登录页」即本次无效。
  已实测：一个普通子会话逐字复述出了这段规则。

### 变更

- 工具注册方式不变，测试角色内的工具仍只在预设作用域生效；新增的只是提示层。

## [0.1.9] - 2026-12-04

### 新增

- `scripts/smoke-zentao.mjs`（`pnpm smoke:zentao`）：真实系统回归脚本。用真实浏览器登录后
  **从导航菜单自动发现页面**（不再靠猜 URL），全量审计并留下截图、`audit.json`、`report.md`；
  退出码 0/1/2 分别表示全通过、有失败页、登录或发现问题本身失败。凭据只从环境变量读取。
  该脚本只在仓库里，不随 npm 包发布。

### 修复

- `auditPages` / `runFlow` 省略 `artifactsDir` 时不再抛出
  `TypeError: The "path" argument must be of type string`，改为回落到插件默认证据目录。

### 变更

- `pnpm check` 改为自动收集 `lib/*.js` 与 `scripts/*.mjs`，不再手写文件清单
  （此前新增 `lib/report.js` 时被漏掉）。

## [0.1.8] - 2026-12-04

### 修复

- **报告摘要隐藏失败请求。** `report.md` 与工具返回的「关键证据」列只统计了 console 报错、
  未捕获异常和 HTTP 错误，漏掉了网络层失败（如被导航打断的 `ERR_ABORTED`）。
  于是一个「页面正常但有个子请求挂了」的页会在摘要里显示 `—`，看起来毫无异常，
  而 `audit.json` 里其实有记录。现在失败请求也计入摘要，写明条数。
  实测禅道测试页：修复前显示 `—`，修复后显示「失败请求 1」。

### 变更

- 测试 16 → 17：新增「页面正常但有失败请求时，摘要必须体现」的回归用例。

## [0.1.7] - 2026-12-04

### 新增

- **每次运行写一份 `report.md`**，与截图和 JSON 证据放在同一个时间戳文件夹里。
  内容是结论表格、失败页面的逐条证据、以及内嵌的截图；截图使用相对路径，
  因此整个文件夹可以独立移动、归档，或在代码托管页面上直接预览。
  不打开 DSH 也能翻历史报告，也便于把某次结果附到工单或提交进项目文档。

### 变更

- markdown 渲染抽到 `lib/report.js`，工具返回值与磁盘报告共用同一份实现，避免两者漂移。
  工具返回值仍使用绝对路径（供模型与 UI 使用），`report.md` 使用相对路径。
- 测试 14 → 16：新增报告落盘、相对路径、内嵌截图的回归用例。

## [0.1.6] - 2026-12-04

### 变更

- 证据目录改为 **`.dsh-tester/test-reports/<日期>_<时间>_<audit|flow>/`**。插件在项目根目录下
  只占一个 `.dsh-tester/`，截图、JSON 证据以及后续的文档类报告都按类型归在里面，
  不再把产物直接堆到项目根。`.gitignore` 只需忽略 `.dsh-tester/` 一行。
- 测试 13 → 14：新增默认产物路径的断言。

## [0.1.5] - 2026-12-04

### 新增

- **`web_flow` 支持 iframe 内的元素。** Playwright 的 `page.locator` 不会进入子 frame，
  而服务端渲染应用（禅道等）把整个业务界面放在 iframe 里，导致所有交互都超时、而页面其实正常渲染。
  现在选择器在主文档找不到时会依次搜索每个子 frame；`expectText` 不带 target 时也会汇总所有 frame 的文本。
  实测禅道：点击 iframe 内的用例链接由超时失败变为成功跳转 `m=testcase`。

### 变更

- 测试 12 → 13：新增「在 iframe 内点击并断言」。

## [0.1.4] - 2026-12-04

### 修复

- **登录态失效时给出「假通过」。** `setupSteps` 如果最后一步只是 `waitFor body` 这类恒成立的断言，
  登录请求还没完成就导航走了，审计会在未登录状态下跑完全部页面，然后返回「HTTP 200、无报错、全部通过」——
  实际测到的是登录页。现在每页记录 `finalUrl` 与 `redirectedToLogin`，一旦落在登录页就判失败，
  并在报告里直接写明「这页的检查结果不可信」。
- `web_flow` 的截图步骤失败时算作失败步（此前报 `screenshot failed` 却仍标记通过）。截图是硬要求，不能静默降级。

### 变更

- 工具说明与角色约束补充：`setupSteps` 必须以一条真实验证结尾（`expectUrl` 指向登录后地址，或
  `expectVisible` 指向只有登录后才有的元素）；报告里出现「跳到登录页」即为本次审计无效，必须重跑。

## [0.1.3] - 2026-12-04

### 修复

- **iframe 应用的渲染判定错误。** 之前只统计顶层文档的正文，服务端渲染应用（如禅道）把正文装在
  iframe 里，顶层只剩导航文字，导致 `textLength` 恒为一个很小的值；外壳文字少于 20 字时会误判白屏。
  现在汇总所有子 frame 的文本，并新增 `topTextLength`、`frameCount` 两个字段便于分辨。
  实测禅道「地盘」页：修复前恒为 49 字，修复后 1547 字（顶层 49 + iframe 1498）。
- **截图互相覆盖。** 截图文件名只取 URL 的 host+path、丢掉了 query，而 `index.php?m=my&f=index`
  这类页面完全靠 query 区分，导致多个页面写到同一张截图。现在文件名包含完整路由加短哈希。

### 变更

- 证据目录默认改为 `test-reports`，每次运行在其下新建 `<日期>_<时间>_<audit|flow>/` 文件夹，
  历史结果不再被覆盖。
- 角色约束新增两条硬规则：前端必须用真实浏览器验证（禁止用 curl 等 HTTP 请求代替）；
  每次前端测试必须留截图。

## [0.1.2] - 2026-12-04

### 修复

- 插件列表不显示图标。原因有两个：`package.json` 缺少顶层 `icon` 字段（插件管理器读的是
  这个字段，`exports["./icon"]` 不够），且 `icon.svg` 使用 `currentColor`，在以 `<img>`
  方式加载时会退化成黑色，深色主题下等于隐形。改为显式配色的蓝底白窗加对勾。

## [0.1.1] - 2026-12-04

首个发布到 npm 的版本。

### 变更

- 文档、包描述、以及模型可见的工具说明（`web_audit` / `web_flow` 及其参数）全部改为中文。
  工具名、参数名和枚举值保持不变，因此现有调用和配置无需改动。
- 发布说明的提取逻辑不再把 CHANGELOG 底部的链接定义带进 Release 正文。

## [0.1.0] - 2026-12-04

### 新增

- `tester` 预设角色：测试工程师人设、浏览器工具、证据先行的汇报规范。
- `tester_subagent` 工具：任意会话都能把测试任务委派给测试角色。
- `web_audit` 工具：审计一组页面的白屏渲染、未捕获异常、console 错误、失败请求、
  HTTP ≥ 400 响应、框架错误覆盖层，并逐页截图。`setupSteps` 可只登录一次，
  之后所有审计页面复用同一个浏览器会话。
- `web_flow` 工具：执行一条声明的用户旅程（`goto`、`click`、`fill`、`press`、`select`、
  `hover`、`wait`、`waitFor`、`expectVisible`、`expectHidden`、`expectText`、`expectValue`、
  `expectUrl`、`expectNoErrors`、`screenshot`），并报告是哪一步断的。
- 浏览器解析优先使用本机已安装的 Google Chrome 或 Microsoft Edge，因此安装本插件不会下载浏览器。
- 每次运行都会在 `.dsh-tester/` 下留下截图和一份 JSON 证据副本。

[未发布]: https://github.com/Jieay/dsh-tester/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.2
[0.1.1]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.1
[0.1.0]: https://github.com/Jieay/dsh-tester/releases/tag/v0.1.0