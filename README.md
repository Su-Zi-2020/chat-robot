# 角色 AI 聊天（Vue 3 + Express + SQLite + DeepSeek）

一个「有人设、能记住、会说人话」的 AI 角色聊天应用。前后端分离：

- `web/` — Vue 3 + Vite，开发端口 **5173**
- `server/` — Express，端口 **3100**

> 「明前奶绿」只是当前使用的角色卡，换成任何角色都行（见「角色卡」一节）。

## 现在有什么

| 能力 | 状态 | 实现位置 |
|---|---|---|
| 流式对话 | ✅ | SSE，`routes/chat.js` + `services/llm.js` |
| 多用户 + 登录 | ✅ | GitHub OAuth，cookie `sid`，`routes/auth.js` |
| 历史持久化 | ✅ | SQLite，重启不丢，`dao/messages.dao.js` |
| 超长对话压缩 | ✅ | 滚动摘要 + 保留区，`services/context.js` |
| 角色卡 | ✅ | `persona` 表：人设 + 示例 + 末尾复述 |
| 语音 | ✅ | Fish Audio TTS，文本清洗 + 磁盘缓存，`services/tts.js` |
| 长期记忆 | ❌ | 未实现（`../companion/` 里有 Python 原型，待移植） |
| 世界书 / 按需设定 | ❌ | 未实现 |
| 自动测试 | ❌ | 未实现 |

## 快速开始

### 1. 后端

```bash
cd server
npm install
npm run db:init     # 首次：建表（可重复执行）
npm run dev         # → http://localhost:3100
```

配置 key，两处任选，**环境变量优先**：

```bash
export DEEPSEEK_API_KEY=sk-xxxx
```

```js
// server/config/config.js（已 gitignore，不会被提交）
export const config = {
    apiKey: 'sk-xxxx',
    baseUrl: 'https://api.deepseek.com/v1',
    tts: { apiKey: 'xxx', modelId: 'xxx' }, // 不配则 /api/tts 返回 503，不影响文字聊天
};
```

都没配时接口返回 `code: 2001` 并提示去配置，不会静默失败。

### 2. 前端

```bash
cd web
npm install
npm run dev         # → http://localhost:5173
```

打开 **5173**（不是 3100）。`vite.config.js` 把 `/api` 代理到 3100，所以后端不用装 CORS。

### 常用命令

| 命令 | 位置 | 作用 |
|---|---|---|
| `npm run dev` | server / web | 开发（后端 `--watch` 自动重启） |
| `npm start` | server | 生产启动 |
| `npm run db:init` | server | 建表 / 补列，可重复执行 |
| `npm run db:tables` | server | 终端里看表名、行数、最近 5 条消息 |
| `npm run db:reset` | server | 删库重建（清空所有历史和用户） |

## 目录结构

```
agent/
├── web/                        Vue 3 + Vite
│   ├── vite.config.js          proxy: /api → localhost:3100
│   └── src/
│       ├── api.js              后端调用的唯一出口（信封 / 错误 / SSE 解析）
│       ├── App.vue             全局壳 + 全局样式
│       └── views/ChatView.vue  聊天页（模板 + 逻辑 + 样式在一起）
│
├── server/                     Express
│   ├── persona/                角色设定「源文件」：SOUL.md + SKILL.md（不进上下文）
│   ├── config/config.js        本地配置（含 key，gitignore）
│   └── src/
│       ├── app.js              组装：中间件 + 路由
│       ├── server.js           进程入口：监听端口、清理过期 session
│       ├── config.js           总配置：env 优先 → config/config.js
│       ├── config/             context.js（上下文参数）、database.js（SQLite 连接）
│       ├── http.js             响应信封 success / fail + 业务码
│       ├── http-client.js      带 curl 兜底的 JSON 请求（GitHub OAuth 用）
│       ├── cookies.js          cookie 解析
│       ├── dao/                纯 SQL：messages / sessions / users
│       ├── db/                 init.js（建表 / 迁移）、inspect.js（查表）
│       ├── middleware/         auth.js（attachUser / requireUser）
│       ├── routes/             chat / messages / persona / tts / auth
│       └── services/           llm（模型）、tts（语音）、persona（角色卡）、
│                               context（装配 + 摘要）、tokens（token 估算）
│
└── docs/                       api.md / context.md / database.md
```

## 读代码的顺序

这个项目的文件按「职责」分层（routes → services → dao → db），建议按这个顺序读：

1. **`server/src/app.js`** — 先看有哪些路由，知道全貌
2. **`server/src/routes/chat.js`** — 一次请求的完整流程（校验 → 装配 → 流式转发 → 落库 → 压缩）
3. **`server/src/services/context.js`** — 上下文怎么拼、摘要怎么压（最复杂的一块）
4. **`server/src/services/persona.js`** — 人设从哪来、怎么渲染成 system
5. **`web/src/api.js`** → **`web/src/views/ChatView.vue`** — 前端怎么调、怎么渲染流

## 角色卡

人设分两处，**只有第二处会进上下文**：

| 位置 | 是什么 | 进上下文？ |
|---|---|---|
| `server/persona/SOUL.md` + `SKILL.md` | 编写用的完整设定（约 1.8 万字） | ❌ 否 |
| `persona` 表：`prompt` + `examples` + `tail_prompt` | 运行时真正使用的版本 | ✅ 是 |

改人设的流程：**先改源文件 → 再提炼进 `persona` 表**（走 `POST /api/persona/save`，或直接改库）→ 重启服务。

启动日志会打印当前用量，调语气时先看这个数：

```
[persona] 已加载「明前奶绿」：人设 196 token · 3 条示例 · 末尾复述 63 token
```

## 已知限制

| 问题 | 说明 |
|---|---|
| 没有测试 | 压缩、摘要、装配这几块出错是**静默**的（AI 莫名忘事），最该补 |
| 人设两处不同步 | 改 `persona/*.md` 不会自动生效，得手动提炼进表 |
| 没有长期记忆 | 跨会话只靠一段摘要，记不住"你是谁" |
| `context.js` 的预算不变量没算人设 | 人设变大时压缩触发会偏晚，期间历史会被静默裁剪 |

## 文档

| 文件 | 内容 |
|---|---|
| `docs/api.md` | 接口契约、业务码、curl 契约测试 |
| `docs/context.md` | 上下文装配与滚动摘要的设计 |
| `docs/database.md` | 表结构、索引、典型查询、设计取舍 |
