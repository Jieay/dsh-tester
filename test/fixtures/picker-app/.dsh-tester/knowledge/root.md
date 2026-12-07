# root

被测对象：http://127.0.0.1:4791/

## 自定义 picker 筛选：select 动作无效，要先点 trigger 再点 item

**为什么原语不行**：下拉不是原生 <select>，web_flow 的 select 动作报 Element is not a <select>；菜单是懒渲染的，不点 trigger 时 DOM 里没有 .picker-item

**怎么做**：
```js
await frame.locator('[data-testid=status-trigger]').click()
await frame.locator('.picker-menu .picker-item', { hasText: '待办' }).click()
await expect.text('[data-testid=count]', '共 8 条')
```

**验证于**：picker-app 1.0.0，2026-12-07 · 来源：2026-12-07_11-30_flow（第一次测试留下的）
