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

### 文档同步是硬要求

**插件更新必须同步相关文档，且与功能改动同一次提交。** 工具参数、模式、目录、经验流程、默认值、
安装或重启要求变化时，按影响面更新 README、DETAIL、人设/技能、模板、SECURITY 和 CHANGELOG；
不能只改代码和人设。完整清单见仓库根目录的 `AGENTS.md`。

纯内部重构且没有外部行为变化时，可以不改使用文档，但提交说明必须明确「无行为变化」。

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
| `lib/run.js`、`lib/session.js`、`lib/paths.js`、`lib/knowledge.js`、`lib/setup.js`（编排、会话、路径、经验） | 1 + 2 级；改了会话或产物归属再加 3 级 |
| `cordis.patch.yml`、`index.js`、`usage.js`（装配、提示、工具注册） | 1 + 3 级 |
| `lib/schemas.json`（工具契约） | 1 + 3 级，且要跑 `npm publish --dry-run` 确认 |
| `skills/*.md`、`templates/`（模型照着执行的规则文本） | 1 级；改变了委派或验收口径的加 3 级 |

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

### 发布时的三个坑（`make release` 已经替你处理）

发布流程里最容易出错的不是命令长，是「以为发成功了其实没有」。下面三个都实际踩过，
现在 `scripts/publish.mjs` 每一步都用真实请求验证，不信退出码：

| 坑 | 表现 | 脚本怎么处理 |
| --- | --- | --- |
| token 过期 | `npm publish` 报 `E404`「包不存在」而不是 `E401`，极具误导性（registry 的反枚举设计） | 发布前先跑 `whoami`，失效就停下来让你重新登录 |
| 还在处理 | `PUT 202` 退出码 0，`dist-tags` 几分钟后才更新，实测 40 秒到 7 分钟 | 发布后**真实 `npm install` 到临时目录**，最多等 3 分钟，装得上才算成功 |
| tarball 不一致 | 元数据对了，`tarball` 却 404 | 同上，真实安装能同时发现 |
| tag 落后 | 修复提交后忘了重打 tag，发出去的东西和 tag 对不上 | 检查 `v<版本>` 必须指向 HEAD，否则拒绝 |

另外，账号开了 2FA 时 `npm publish` 会打印链接等你在浏览器确认。脚本对这一步**继承 stdio**，
不会和 2FA 死锁——这是写脚本时自己踩出来的。

### 三条必须遵守的约束

1. **不要从 `@deepseek-ai/*` 导入任何东西。** 以 `link:` 方式从工作区安装的 bundle，
   Node 会按真实路径解析，这些标识符无法解析，激活时会报 `tester-tools ...: never started`。
   工具 schema 因此预编译在 `lib/schemas.json`。
2. **改了运行时代码必须在运行中的 profile 里重装**：`plugin_manager` 的 `remove_bundle` 再
   `install_bundle`。适用于 `cordis.patch.yml`、`index.js`、`usage.js`、`knowledge.js`、`skill.js`
   和 `skills/*.md`。重复 `install_bundle` 会返回 `already-installed`，不会重新应用补丁。
3. **重装后不要只看返回值，要确认行为。** DSH 用原生 `import()` 加载插件，Node 对同一个
   `file://` URL 在进程内只加载一次。实测出现过入口已热重载、依赖模块仍是旧实例的情况，
   表现是「文件里明明有这个导出，加载器报没有」：0.11.0 的 `renderKnowledge`、0.11.4 的 `renderInbox`。
   0.18.0 和 0.19.0 在 DSH 24.22.3 上 `remove_bundle` + `install_bundle` 返回 `applied` 后，
   用探测调用确认过运行中的进程已是新行为。所以：返回 `applied` 时做一次最小调用确认；
   返回 `restart-required`，或出现 `does not provide an export named …`，就重启 DSH。
   **本地新进程 `import()` 正常 ≠ 运行中的 DSH 正常**——单测都在新进程，测不出这个。

### 发布（维护者）

全部通过 `Makefile`，不要手动敲 `git tag` / `npm publish`。

```bash
# 改完代码
make check          # 语法 + 全部测试 + 发布前预检（不发布）
make tag            # 给当前版本打 tag 并推送；tag 已存在但不指向 HEAD 会拒绝
make release-fast   # 发布 + 真实安装验证（刚跑过测试，跳过测试套件）
```

或者一步到位：

```bash
make release        # check（含测试）→ 发 → 真实安装验证
```

**不要 `make check` 之后紧接 `make release`**——`release` 内部已含完整检查，连着跑测试套件会跑两遍。
`make check` 通过后用 `release-fast`。

其他入口：`make pack` 看会发布什么（不发布）；`make install` 重装到本机 DSH。
不用 make 的话，`npm run release` / `npm run publish:check` 等价。

**先升版本号**：改 `package.json` 的 `version` 并在 `CHANGELOG.md` 加一节，提交后再 `make tag`。

**本地生效 ≠ 发布**：本机 DSH 用的是 `link:` 安装，改代码后重装即生效（必要时重启），**不需要发 npm**。
发 npm 只为两件事：给别人装，或留一个可回滚的版本节点。别每改一行就发一次。

发布后如果需要在本机 DSH 里生效，还要 `make install`（或手动 `remove_bundle` + `install_bundle`），
进程里还是旧模块时（见上面第 3 条）重启 DSH。

版本号含义：`MAJOR.MINOR.PATCH`。破坏兼容的改动（例如工具名、参数、补丁结构变化）才动 MAJOR；
新增能力动 MINOR；修 Bug 动 PATCH。工具名和 `cordis.patch.yml` 里的行 id 属于对外契约，
改动时要在 CHANGELOG 里显式标注。