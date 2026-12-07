# root

被测对象：http://127.0.0.1:4791/

## 自定义 picker 筛选：select 动作无效，要先点 trigger 再点 item

**为什么原语不行**：下拉不是原生 <select>，web_flow 的 select 动作报 Element is not a <select>。页面上还有 6 个**静态 decoy** `.picker-item`（始终可见、有手型光标但没绑事件），选择器必须用 `.picker-menu .picker-item` 限定，否则会点到死元素

**怎么做**：
**原语就够，不用 script**：
```
click [data-testid=status-trigger]
click #status-picker .picker-menu .picker-item[data-value="todo"]
expectText [data-testid=count] "共 8 条"
```
「全部」项是 `[data-value=""]`。状态菜单打开时会盖住优先级 trigger，切换 picker 前先选中一项关闭菜单。

**验证于**：picker-app 1.0.0，2026-12-07 · 来源：2026-12-07_11-30_flow；2026-12-07_15-24 复验修订（原语即可，措辞校正）

## status 与 priority 完全相关，组合筛选只有 8 或 0

**为什么原语不行**：server.mjs 两者都用 i%3，todo 恒配 P0。设计组合用例时用「8→0→8」序列，否则前后都是 8 条无法证明筛选生效

**怎么做**：
```js
// 组合用例：待办+P0=8 → 待办+P1=0 → 待办+P0=8，每步计数都要变化
```

**验证于**：picker-app 1.0.0，2026-12-07 · 来源：2026-12-07_15-24_flow-ywh74
