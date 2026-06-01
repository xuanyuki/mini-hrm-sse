# 最小化 HMR Demo — 零依赖学习版（pnpm）

## 目标
用 **零 npm 依赖**（仅 Node.js 原生模块）实现一个最小可用的 HMR Demo，
清晰展示热更新的三个核心环节：**文件监听 → 服务端推送 → 客户端模块替换**。

## 关键技术选型

| 环节 | 方式 | 理由 |
|------|------|------|
| 包管理 | pnpm | 用户指定 |
| 文件监听 | Node.js 原生 `fs.watch` | 零依赖 |
| 服务端推送 | SSE (Server-Sent Events) | 浏览器原生支持，比 WebSocket 简单 |
| 静态服务 | Node.js 原生 `http` | 零依赖 |
| 模块加载 | `<script type="module">` + `import()` 动态导入 | 浏览器原生 ES Module |
| 模块替换 | 动态 `import()` 带上 `?t=` 时间戳绕过缓存 | 最简方案 |

## 架构图

```
修改 counter.js
      │
      ▼
 fs.watch 检测到变更
      │
      ▼
 SSE 推送 { module: "/counter.js" }
      │
      ▼
浏览器 HMR Runtime 收到消息
      │
      ▼
import("/counter.js?t=xxx") 重新加载模块
      │
      ▼
执行 accept 回调，替换 DOM
```

## 文件结构（共 3 个源文件 + 1 个配置文件）

```
mini-hrm/
├── package.json           # pnpm 项目配置（无外部依赖）
├── server.js              # 开发服务器（HTTP + SSE + fs.watch）
└── public/
    ├── index.html         # 入口页面 + HMR 运行时（内联）
    └── counter.js         # 演示模块（修改它来验证 HMR）
```

## 实现步骤

### Step 1: 创建 `package.json`
- 包名 `mini-hmr-demo`，`"private": true`
- `"type": "module"` 开启 ES Module（方便写 `import` 语法）
- 添加 scripts：
  - `"dev": "node server.js"` — 启动开发服务器
- 无需 `dependencies` / `devDependencies`（零外部依赖）

### Step 2: 实现 `server.js`
- 用 `import { createServer } from "node:http"` 创建服务
- 静态文件路由：
  - `/` → 返回 `public/index.html`
  - `/counter.js` → 返回 `public/counter.js`（带 `Content-Type: application/javascript`）
- SSE 端点：`/__hmr__`
  - 设置响应头 `Content-Type: text/event-stream`、`Cache-Control: no-cache`、`Connection: keep-alive`
  - 保持长连接，将每个客户端 `res` 对象存入 `clients` 数组
  - 客户端断开时从数组中移除
- 使用 `fs.watch(publicDir, { recursive: true })` 监听 `public/` 目录
- 文件变更时，遍历 `clients` 数组，向每个客户端写入 SSE 格式数据：
  ```
  data: {"module":"/counter.js"}\n\n
  ```
- 监听端口 `3000`，启动后打印地址

### Step 3: 实现 `public/index.html`（内含 HMR Runtime）
- 建立 SSE 连接：`new EventSource("/__hmr__")`
- 维护模块回调表 `window.__hmrCallbacks = {}`
- 暴露全局 API：
  ```js
  window.hmr = {
    accept(modulePath, callback) {
      window.__hmrCallbacks[modulePath] = callback
    }
  }
  ```
- 收到 SSE 消息时：
  - 解析 `JSON.parse(event.data)`
  - 查找 `__hmrCallbacks[module]`
  - 若有回调 → `import(module + "?t=" + Date.now())` 绕过缓存重新加载 → 调用回调并传入新模块导出
  - 若无回调 → `console.warn("[HMR] 模块 ${module} 未注册热更新，将刷新页面")`
- 加载演示模块：
  ```html
  <script type="module" src="/counter.js"></script>
  ```

### Step 4: 实现 `public/counter.js`（演示模块）
- 在 DOM 中渲染一个计数器：包含一个显示数字的 `<span>` 和一个 `+1` 按钮
- 使用闭包维护 `count` 状态（热更新时通过 `_state` 导出保持状态不丢失）
- 导出 `_state` 用于跨热更新保持计数
- 调用 `hmr.accept("/counter.js", (newMod) => { ... })` 注册热更新：
  - 用新模块的渲染逻辑重新渲染 DOM
  - 但保持 `count` 状态不变
- 修改该文件（如改按钮文字、颜色），保存后浏览器不刷新即看到变化

### Step 5: 验证
- `pnpm dev` 启动服务器
- 浏览器打开 `http://localhost:3000`
- 点击几次计数器按钮，记住当前数值
- 修改 `counter.js`（如把按钮文字从 "+1" 改成 "++"）
- 保存文件 → 观察浏览器：
  - 页面没有整体刷新
  - 按钮文字已更新
  - 计数器数值保持不变（状态保留）
