# Mini HMR Demo 技术文档

## 1. 项目概述

从零实现的最小化 Hot Module Replacement 原型，**零外部依赖**（仅使用 Node.js 原生模块），展示 HMR 三项核心技术：

| 环节 | 技术 | 实现位置 |
|------|------|----------|
| 文件变更检测 | `fs.watch`（递归监听） | `server.js` |
| 变更事件推送 | SSE（Server-Sent Events，`/__hmr__` 端点） | `server.js` |
| 客户端模块替换 | ES Module 动态 `import()` + `hmr.accept()` API | `index.html`（内联） |

---

## 2. 文件结构

```
mini-hrm/
├── package.json         # 项目元信息，仅一个 dev 脚本
├── server.js            # 开发服务器：HTTP + SSE + fs.watch
└── public/
    ├── index.html       # 入口页面 + HMR Runtime（内联）
    ├── index.css        # 全局样式
    └── counter.js       # 计数器 Demo 模块
```

---

## 3. HMR 完整数据流

```
 修改 counter.js（保存文件）
        │
        ▼
  fs.watch 检测到 change 事件（触发多次）
        │
        ▼
  scheduleBroadcast("/counter.js")   —— 防抖，150ms 内合并
        │
        ▼
  150ms 后执行 broadcast()           —— 遍历所有 SSE 客户端
        │
        ▼
  SSE 推送 → 浏览器 EventSource 收到 onmessage
        │
        ├── .css 文件 ──► updateCSS() → 修改 <link> href 重新加载样式
        │
        └── .js 文件 ──► 查找 __hmrCallbacks[module]
                │
                ├── 有回调 ──► import("/counter.js?t=xxx") 绕过缓存
                │               └──► 调用旧模块注册的 updateUI(newMod)
                │                    └──► 清空 DOM → 调用 newMod.render()
                │
                └── 无回调 ──► console.warn 提示
```

---

## 4. 服务端实现

### 4.1 HTTP + SSE 共用一个端口

```js
const server = createServer(async (req, res) => {
  if (url.pathname === "/__hmr__") {
    // SSE 长连接：不调用 res.end()，持续写入
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    })
    clients.add(res)
    req.on("close", () => clients.delete(res))
  } else {
    // 普通静态文件：读取 → 写 Content-Type → end()
    const content = await readFile(fullPath)
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] })
    res.end(content)
  }
})
```

### 4.2 SSE 协议格式

```
data: {"module":"/counter.js"}\n\n
```

`data:` 前缀 + JSON + 两个换行符 `\n\n` 是 SSE 标准格式。浏览器 `EventSource` 会自动按 `\n\n` 切分消息。

### 4.3 防抖机制

`fs.watch` 在 Windows 上保存一次文件会触发多次 `change` 事件。通过 `pendingBroadcasts` Map 实现：

- 同一文件的新事件到来时，取消之前的定时器
- 150ms 内无新事件才真正执行 `broadcast()`

```js
function scheduleBroadcast(modulePath) {
  if (pendingBroadcasts.has(modulePath)) {
    clearTimeout(pendingBroadcasts.get(modulePath))
  }
  pendingBroadcasts.set(modulePath, setTimeout(() => {
    pendingBroadcasts.delete(modulePath)
    broadcast(modulePath)
  }, 150))
}
```

### 4.4 MIME 类型映射

| 扩展名 | Content-Type | 说明 |
|--------|-------------|------|
| `.html` | `text/html; charset=utf-8` | HTML 页面 |
| `.js` | `application/javascript` | ES Module 必须返回此类型 |
| `.css` | `text/css` | 样式表 |
| `.json` | `application/json` | JSON 数据 |

> **关键**：`.js` 文件必须返回 `application/javascript`，否则浏览器会因 MIME 检查失败而拒绝执行 ES Module。

---

## 5. 客户端实现

### 5.1 HMR Runtime（`index.html` 内联 `<script>`）

#### 核心 API

```js
window.hmr = {
  accept(modulePath, callback) {
    window.__hmrCallbacks[modulePath] = callback
  }
}
```

模块调用 `hmr.accept` 注册自己的热更新回调。`__hmrCallbacks` 是一个全局回调表，key 为模块路径。

#### SSE 消息处理

```js
const es = new EventSource("/__hmr__")
es.onmessage = async (event) => {
  const { module } = JSON.parse(event.data)

  // CSS：直接刷新 <link> 标签
  if (module.endsWith(".css")) {
    updateCSS(module)
    return
  }

  // JS：查找回调 → 动态 import → 调用回调
  const callback = window.__hmrCallbacks[module]
  if (callback) {
    const newMod = await import(module + "?t=" + Date.now())
    callback(newMod)
  }
}
```

#### CSS 热更新

```js
function updateCSS(modulePath) {
  const link = document.querySelector(`link[href="${modulePath}"]`)
  if (link) {
    link.href = modulePath + "?t=" + Date.now()
  }
}
```

不刷新页面，仅修改 `<link>` 的 `href` 属性加时间戳参数，浏览器自动重新拉取并应用新样式。

#### JS 缓存绕过

`import("/counter.js?t=xxx")` 中的 `?t=` 参数不会被服务端处理（静态文件服务忽略查询参数），但浏览器会把 `"/counter.js?t=123"` 和 `"/counter.js"` 视为不同 URL，从而绕过 ES Module 的浏览器缓存，加载到最新代码。

---

### 5.2 计数器模块（`counter.js`）

#### 状态持久化

模块级变量在每次 `import()` 时都会重新创建，因此不能直接在模块内 `let _state = { count: 0 }`。

**解决方案**：状态挂在 `window` 上，模块 reload 时复用已有对象。

```js
window.__hmrState = window.__hmrState || { count: 0 }
const _state = window.__hmrState
```

第一次加载：`window.__hmrState` 为 `undefined`，创建 `{ count: 0 }`。
热更新 reload：`window.__hmrState` 已存在，直接引用，count 保留。

#### render() 守卫

```js
function render() {
  if (container.innerHTML !== "") return  // 已渲染则跳过
  // ...创建 DOM
}
```

模块 reload 时 `render()` 会在顶层执行。守卫保证只在容器为空时才创建 DOM，避免重复挂载。

#### accept 回调

```js
function updateUI(newMod) {
  container.innerHTML = ""    // 清空旧 DOM
  newMod.render()             // 用新模块的 render 重建 DOM
}

hmr.accept("/counter.js", updateUI)
```

`updateUI` 注册在**旧模块**中。热更新时：

1. `import()` 加载新模块（顶层 `render()` 被守卫跳过，容器非空）
2. 旧模块的 `updateUI(newMod)` 被调用
3. 清空容器 → 调用 `newMod.render()` → 重新创建 DOM
4. `_state` 指向 `window.__hmrState`，count 保持原值

---

## 6. 启动与验证

```bash
pnpm dev
```

浏览器打开 `http://localhost:3000`，按以下步骤验证：

| 步骤 | 操作 | 预期结果 |
|------|------|----------|
| 1 | 点击 `+1` 按钮 5 次 | 显示 5 |
| 2 | 修改 `counter.js` 按钮文字 | 按钮文字更新，仍显示 5 |
| 3 | 修改 `counter.js` 按钮颜色 | 颜色更新，仍显示 5 |
| 4 | 修改 `index.css` 背景色 | 背景色即时变化，页面无刷新 |

---

## 7. 关键设计决策

| 决策 | 选择 | 理由 |
|------|------|------|
| 推送协议 | SSE 而非 WebSocket | 单向推送够用，浏览器 `EventSource` 自带断线重连 |
| 依赖策略 | 零外部依赖 | 仅 `http`/`fs`/`path`，最小化学习心智负担 |
| 模块加载 | `<script type="module">` + 动态 `import()` | 浏览器原生 ES Module，无需打包器 |
| 缓存绕过 | URL 加 `?t=` 时间戳 | 最简单的方式，不依赖 Service Worker |
| 状态持久化 | `window.__hmrState` | 避免模块变量在 reload 时丢失 |
| 防抖时间 | 150ms | 在响应速度与合并效率间取平衡 |
