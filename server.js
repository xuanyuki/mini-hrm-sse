// ============================================================
//  Mini HMR Dev Server — 零依赖 HMR 开发服务器
//  核心原理：HTTP 静态服务 + SSE 推送 + fs.watch 文件监听
// ============================================================

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { watch } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";

// 当前文件所在目录（ES Module 中没有 __dirname，需要自己算）
const __dirname = fileURLToPath(new URL(".", import.meta.url));

// 静态文件根目录
const publicDir = join(__dirname, "public");
const PORT = 3000;

// MIME 类型映射：决定浏览器收到文件后如何解析
// 例如 .js 文件必须返回 application/javascript，否则浏览器会拒绝执行
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
};

// ============================================================
//  SSE 客户端管理
//  clients: 存放所有浏览器 SSE 长连接的 response 对象
//  pendingBroadcasts: 防抖定时器，避免 fs.watch 重复触发
// ============================================================

const clients = new Set();
const pendingBroadcasts = new Map();

// 向所有已连接的浏览器推送 HMR 更新消息
// SSE 协议格式：data: <json>\n\n
function broadcast(modulePath) {
  const data = `data: ${JSON.stringify({ module: modulePath })}\n\n`;
  for (const res of clients) {
    res.write(data);
  }
}

// 防抖广播：同一个文件 150ms 内的多次变更只推送一次
// 原因：Windows 上 fs.watch 一次保存会触发多个 change 事件
function scheduleBroadcast(modulePath) {
  if (pendingBroadcasts.has(modulePath)) {
    clearTimeout(pendingBroadcasts.get(modulePath));
  }
  pendingBroadcasts.set(
    modulePath,
    setTimeout(() => {
      pendingBroadcasts.delete(modulePath);
      broadcast(modulePath);
    }, 150),
  );
}

// ============================================================
//  HTTP 服务器 — 同时处理两件事：
//    1. 静态文件服务（/index.html, /counter.js 等）
//    2. SSE 端点（/__hmr__）
// ============================================================

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // --- SSE 端点：浏览器通过 EventSource 连接到这里 ---
  // 这是一个长连接，不会 end()，服务器可以持续向客户端推送消息
  if (url.pathname === "/__hmr__") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream", // SSE 协议要求的 MIME 类型
      "Cache-Control": "no-cache", // 禁止缓存
      Connection: "keep-alive", // 保持长连接
    });
    res.write(":\n\n"); // SSE 协议要求先发送一个注释行，告知连接已建立
    clients.add(res); // 将当前连接加入广播列表
    req.on("close", () => {
      clients.delete(res); // 浏览器关闭/刷新时，从列表中移除
    });
    return;
  }

  // --- 静态文件服务 ---
  let filePath = url.pathname === "/" ? "/index.html" : url.pathname;
  const fullPath = join(publicDir, filePath);

  try {
    const content = await readFile(fullPath);
    const ext = extname(fullPath);
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end("Not Found");
  }
});

// ============================================================
//  文件监听 — HMR 的触发源头
//  recursive: true 表示监听 public/ 及其子目录下所有文件
//  文件变更 → scheduleBroadcast → SSE 推送给浏览器 → 浏览器 import() 热更新
// ============================================================

watch(publicDir, { recursive: true }, (eventType, filename) => {
  if (!filename) return;
  // 统一路径格式：Windows 的 \ 转为 /
  const modulePath = "/" + filename.replace(/\\/g, "/");
  console.log(`[HMR] ${eventType}: ${modulePath}`);
  scheduleBroadcast(modulePath);
});

// 启动！
server.listen(PORT, () => {
  console.log(`🚀 Dev server running at http://localhost:${PORT}`);
});
