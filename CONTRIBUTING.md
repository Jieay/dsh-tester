# 贡献指南

感谢你考虑为本项目做贡献。项目不大，流程也保持轻量。

## 报告 Bug

1. 先在[已有 Issue](../../issues) 里搜一下是否已经有人提过。
2. 用 Bug 模板新建 Issue。
3. 写清楚：你执行了什么、期望什么、实际发生了什么、DSH 版本（`dsh --version`）、
   操作系统，以及它用的是哪个浏览器（工具结果里会写，例如 `chrome`）。

**把工具结果原样贴过来**比文字描述有用得多——它带着证据：页面状态、console 报错、截图路径。

## 提功能建议

请描述你想解决的**问题**，而不只是你想要的 API。这里的测试覆盖决策取决于你在追哪一类故障。

## 提交代码

1. Fork 本仓库。
2. 建分支：`git checkout -b feat/your-feature`。
3. 用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 提交：
   `feat(audit): 识别 hydration 不一致的错误覆盖层`、`fix(flow): 等待文本出现而不是只读一次`。
4. 开 Pull Request，说明行为变化。

### 开发环境

```bash
git clone https://github.com/Jieay/dsh-tester.git
cd dsh-tester
pnpm install
pnpm check   # 语法检查每个模块
pnpm test    # 针对本地夹具应用的真实浏览器测试
```

测试会启动 `test/fixture.mjs`——一个故意做坏的迷你应用——并通过 `lib/run.js` 驱动它。
需要本机装有 Google Chrome 或 Microsoft Edge，否则先执行 `npx playwright install chromium`。

### CI 跑什么

每次推送和每个 PR 都会跑 `pnpm check` 和 `pnpm test`，矩阵是 Node 20 与 22、Linux 与 macOS。
改动行为的 PR 应该带上 `test/` 里能失败的测试——即改动前失败、改动后通过。

### 从缺陷到回归测试的闭环

这个项目最重要的经验：**夹具测试全绿，不代表没问题。** 截至 0.1.12，累计修掉的 7 个缺陷
里，有 6 个是在真实系统上才暴露的——夹具当时全是绿的。

| 缺陷 | 夹具为何测不出 | 发现方式 |
| --- | --- | --- |
| iframe 正文不计入（`textLength` 恒为 49） | 夹具页面没有 iframe | 真实禅道审计，字数明显不合理 |
| 截图文件名冲突、多页覆盖一张 | 夹具的路由不带 query | 真实禅道 3 页只产出 1 张图 |
| 登录态失效仍报「全部通过」 | 夹具 login 一定成功 | 子代理用弱 `setupSteps` 跑出绿，截图却是登录页 |
| iframe 内元素点不动 | 夹具交互都在主文档 | 真实禅道点「用例」标签超时 |
| 报告摘要隐藏失败请求 | 夹具没造「页面正常但子请求失败」 | 子代理指出摘要显示 `—` 但 JSON 里有记录 |
| 截图假失败 | 夹具不会遇到导航竞态 | 真实项目验证报告 `screenshot failed` 但图片存在 |
| 坐标：`artifactsDir` 缺失直接崩 | 测试都传了该参数 | 写冒烟脚本时省略了它 |

所以改动的验证分三级，**能往上走就别只停在第一级**：

| 级别 | 命令 | 覆盖什么 | 成本 |
| --- | --- | --- | --- |
| 1. 夹具测试 | `pnpm test` | 白屏、500、登录、iframe、登录态失效、截图冲突 | 8 秒 |
| 2. 真实项目冒烟 | `pnpm smoke:zentao` | 真实导航、真实 iframe、真实 query 路由、登录跳转 | 30 秒 + 需内网账号 |
| 3. DSH 会话实测 | 开普通会话让它改前端 | 插件在真实会话里是否被主动调用、产物是否落对位置 | 几分钟 |

**改动哪个文件就需要走到哪一级：**

| 改了什么 | 至少验到 |
| --- | --- |
| 只改文档、`docs/`、`README` | 1 级 |
| `lib/report.js`（报告排版） | 1 级 |
| `lib/audit.js`（渲染判定、截图） | 1 + 2 级 |
| `lib/flow.js`（交互、选择器） | 1 + 2 级 |
| `cordis.patch.yml`、`index.js`、`usage.js`（装配、提示、工具注册） | 1 + 3 级 |
| `lib/schemas.json`（工具契约） | 1 + 3 级，且要跑 `npm publish --dry-run` 确认 |

### 缺陷修复的五步流程

发现问题时按这个顺序做，不要跳步：

**1. 复现并留下原始输出。** 不要凭记忆描述。把工具返回值、截图路径、浏览器名原样记下来。
复盘时经常发现「以为是 A，其实是 B」。

**2. 先写一条会失败的测试。** 这是整条流程里最容易跳过、也最值钱的一步。
在 `test/fixture.mjs` 里加一个能触发该缺陷的路由，在 `test/tester.test.mjs` 里加断言：

```js
test('audit flags a page that lands on the login form instead of passing', async () => {
  const report = await auditPages({ urls: [`${fixture.baseUrl}/protected`], ...common() })
  const [page] = report.pages
  assert.equal(page.redirectedToLogin, true)
  assert.equal(page.ok, false, 'a login page must not be reported as a passing business page')
})
```

跑一次 `pnpm test`，**确认它是红的**。如果它本来就绿，说明测试没有真的覆盖这个缺陷。

**3. 修。** 改完再跑，应该转绿。

**4. 跑全套 + 升级别验证。**

```bash
pnpm check && pnpm test          # 1 级，必须全绿
ZENTAO_ACCOUNT=... ZENTAO_PASSWORD=... pnpm smoke:zentao   # 2 级，按上表要求
```

**5. 提交并记进 CHANGELOG。** 提交信息写清「现象 → 根因 → 修法」，不是只写「fix bug」：

```text
fix: 截图不再假失败

Playwright 偶发「文件已写盘但仍抛错」，capture() 于是返回空值，
web_flow 的截图步骤与 setupSteps 的截图步骤被判失败，而磁盘上截图完好。

两次 screenshot 都失败后先检查磁盘，存在且非空即采信。
测试 17 → 18。
```

CHANGELOG 里写清**这个缺陷是怎么被发现的**——下一个人能据此判断自己是否踩到同一类问题。

### 两个只在发布时才会遇到的坑

**1. `npm publish` 返回「正在处理」不是失败。** 正常输出末尾是：

```text
notice Your package is being processed and may take a few minutes to become available.
http fetch PUT 202 https://registry.npmjs.org/@jieay%2fdsh-tester ...
verbose exit 0
```

`202` 表示已接受待处理，延迟从 40 秒到 7 分钟都见过。**别急着查、更别重发**——重复发布会因版本已存在而报错。
判断是否成功，看 `~/.npm/_logs/` 里最新日志有没有 `exit 0`，或者等一两分钟再查。

**2. tarball 直链 404 不代表装不上。** 曾出现 `dist-tags` 已是新版本、直接访问
`https://registry.npmjs.org/@jieay/dsh-tester/-/dsh-tester-0.1.12.tgz` 却持续 404，
而 `npm install @jieay/dsh-tester@0.1.12` 8 秒装完且内容正确。
判定包是否可用，用**真实安装**验证，不要只看直链：

```bash
mkdir -p /tmp/verify && cd /tmp/verify && echo '{"name":"v","version":"1.0.0","private":true}' > package.json
npm install "@jieay/dsh-tester@<版本>" --registry=https://registry.npmjs.org --no-audit --no-fund
node -e "console.log(require('@jieay/dsh-tester/package.json').version)"
```

### 两条必须遵守的约束

1. **不要从 `@deepseek-ai/*` 导入任何东西。** 以 `link:` 方式从工作区安装的 bundle，
   Node 会按真实路径解析，这些标识符无法解析，激活时会报 `tester-tools ...: never started`。
   工具 schema 因此预编译在 `lib/schemas.json`。
2. **改 `cordis.patch.yml` 后必须在运行中的 profile 里重装**：`plugin_manager` 的
   `remove_bundle` 再 `install_bundle`。重复 `install_bundle` 会返回 `already-installed`，
   不会重新应用补丁。

### 发布（维护者）

```bash
# 1. 更新 CHANGELOG.md，并改 package.json 里的版本号
pnpm check && pnpm test
git commit -am "chore(release): v0.x.0"
git tag -a v0.x.0 -m "Release v0.x.0"
git push origin main --tags          # 推 tag 会创建 GitHub Release
npm publish --registry=https://registry.npmjs.org   # scoped 包发布会自动公开
```

npm 仓库必须是公共源。像 `registry.npmmirror.com` 这样的镜像可以读，但**不能接受发布**，
所以要显式传 `--registry`；上面的「两个只在发布时才会遇到的坑」说明了发布后该怎么确认。

发布后如果需要在本机 DSH 里生效，还要在插件管理器里 `remove_bundle` + `install_bundle`，
然后重启 DSH——运行中的进程持有旧的模块实例，不重启不会加载新代码。

版本号含义：`MAJOR.MINOR.PATCH`。破坏兼容的改动（例如工具名、参数、补丁结构变化）才动 MAJOR；
新增能力动 MINOR；修 Bug 动 PATCH。工具名和 `cordis.patch.yml` 里的行 id 属于对外契约，
改动时要在 CHANGELOG 里显式标注。