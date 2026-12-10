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
│       ├── config/             配置目录
│       │   ├── index.js            总配置：env 优先 → server/config/config.js
│       │   ├── context.js          上下文 / 压缩参数
│       │   └── database.js         SQLite 连接（WAL、busy_timeout）
│       ├── respond.js          响应信封 success / fail + 业务码
│       ├── fetch-json.js       JSON 请求；遇 TLS 中间人错误回退 curl
│       ├── curl.js             用 curl 发请求（本机 TLS 中间人 / 显式代理时）
│       ├── dao/                纯 SQL：messages / sessions / users
│       ├── db/                 init.js（建表 / 迁移）、inspect.js（查表）
│       ├── middleware/         auth.js（attachUser / requireUser）、cookies.js
│       ├── routes/             chat / messages / persona / tts / auth
│       └── services/           llm（模型）、tts（语音）、persona（角色卡）、
│                               context（装配 + 摘要）、tokens（token 估算）
│
└── docs/api.md                 接口契约
```

## 读代码的顺序

文件按「routes → services → dao → db」分层，建议按这个顺序读：

1. **`server/src/app.js`** — 先看有哪些路由，知道全貌
2. **`server/src/routes/chat.js`** — 一次请求的完整流程（校验 → 装配 → 流式转发 → 落库 → 压缩）
3. **`server/src/services/context.js`** — 上下文怎么拼、摘要怎么压（最复杂的一块）
4. **`server/src/services/persona.js`** — 人设从哪来、怎么渲染成 system
5. **`web/src/api.js`** → **`web/src/views/ChatView.vue`** — 前端怎么调、怎么渲染流

## 核心设计

### 上下文装配顺序

```
[system]          人设 + 示例                 ← 常驻，放最前
[system]          摘要（更早的对话）           ← 有摘要时
[user/assistant]  最近原文
[system]          末尾复述（tail_prompt）      ← 常驻，放最后防稀释
```

**为什么末尾还要复述一次**：长上下文里靠前的内容会被稀释（`lost in the middle`），
把最关键的行为约束在最后再压一遍，成本极低但效果明显。

### 装配 `buildContext(userId)`

```
1. 读 conversation_state：summary、summary_until_id
2. 取 id > summary_until_id 的【全部】原文（按 id 升序）
3. 拼装：人设 → 摘要 → 原文 → 末尾复述
4. 若总 token > maxInputTokens：从最老的问答开始成对丢弃，直到不超预算
```

**第 2 步必须取「全部」，不能只取最后 N 条**——否则 `until_id` 和窗口之间会出现
「既没进摘要、也没发给模型」的空洞，表现为 AI 莫名忘事（实测踩过）。

返回的数组**不含**人设和本轮输入，由调用方追加。

### 压缩 `compactIfNeeded(userId)`

异步、幂等、失败只记日志，触发点在回复发出**之后**，不阻塞用户。

```
1. 取保留区（最近 recentMessages 条）之外的历史
2. 保留区没满 / 条数不够 / token 不到阈值 → 返回 false
3. 调模型：已有摘要 + 新增对话 → 新摘要
4. 写 conversation_state：summary、summary_until_id = 保留区最小 id - 1
```

参数集中在 `server/src/config/context.js`，全部可用环境变量覆盖：

| 配置项 | 环境变量 | 默认 | 含义 |
|---|---|---|---|
| `maxInputTokens` | `MAX_INPUT_TOKENS` | 24000 | 每次请求输入上限 |
| `recentMessages` | `RECENT_MESSAGES` | 24 | 压缩时保留原文的条数 |
| `compactTriggerTokens` | `COMPACT_TRIGGER_TOKENS` | 18000 | 未摘要历史超过它就压缩 |
| `summaryMaxTokens` | `SUMMARY_MAX_TOKENS` | 800 | 摘要输出上限 |
| `minCompactGapMessages` | `MIN_COMPACT_GAP` | 24 | 两次压缩的最小间隔条数 |
| `maxMessageChars` | `MAX_MESSAGE_CHARS` | 2000 | 单条消息字符上限 |

**关键不变量**（启动时校验，破坏会打警告）：

```
maxInputTokens(24000) > compactTriggerTokens(18000) + summaryMaxTokens(800) + 保留区(~1440)
```

破坏了就会出现「还没被摘要就被裁掉」的消息。

### token 估算

不做精确 tokenizer，按比例粗估（误差 ±20%），只用于「是否压缩 / 是否裁剪」的判断：

```js
汉字 / 1.5 + 其他字符 / 4 + 每条 4 token 开销
```

### 数据模型

五张表，关系很简单：

```
users 1 ──── N sessions              （多设备 / 多浏览器）
users 1 ──── N messages              （一个用户的历史）
users 1 ──── 1 conversation_state    （滚动摘要 + 压缩游标）
persona                               （角色卡，单例表，永远只有 id = 1）
```

建表脚本 `server/src/db/init.js`（`npm run db:init`，可重复执行），读写封装在 `dao/*.dao.js`。

几个值得说的取舍：

| 选择 | 原因 |
|---|---|
| `users` 用 `github_id` 而不是 `login` 做唯一键 | GitHub 改名后 `login` 会变，`id` 不变 |
| `sessions` 不存 GitHub access_token | 只在登录那一刻用一次，可撤销、会过期，不是身份标识 |
| 没有 `conversations` 表 | 当前一个用户只有一条连续对话流，不需要分段 |
| 消息成对写入（事务） | 不会出现「有问无答」的残缺轮次 |
| `messages.user_id` 不建外键到 `users` | 删用户时不想级联删掉历史 |
| `created_at` 用 INTEGER 毫秒 | 比 DATETIME 字符串好排序，无时区歧义 |
| WAL 模式 | 读写并发更好，崩溃恢复更安全 |

典型的装配查询：

```sql
-- 取摘要之后【全部】原文（不是只取最近 N 条）
SELECT id, role, content FROM messages
WHERE user_id = ? AND id > ? ORDER BY id;      -- ? = summary_until_id
```

## 角色卡

人设分两处，**只有第二处会进上下文**：

| 位置 | 是什么 | 进上下文？ |
|---|---|---|
| `server/persona/SOUL.md` + `SKILL.md` | 编写用的完整设定（约 1.8 万字） | ❌ 否 |
| `persona` 表：`prompt` + `examples` + `tail_prompt` | 运行时真正使用的版本 | ✅ 是 |

**为什么不直接塞进去**：实测每轮约 11k token、吃掉 45% 的上下文预算，且模型在这么长的
prompt 里只会抓住最突出的两三个特征，绝大多数规则不生效。

改人设的流程：**改源文件 → 提炼进 `persona` 表**（`POST /api/persona/save`，或直接改库）→ 重启。
启动日志会打印当前用量：

```
[persona] 已加载「明前奶绿」：人设 196 token · 3 条示例 · 末尾复述 63 token
```

> ⚠️ **许可证**：`SOUL.md` / `SKILL.md` 来自社区项目
> [colourfulmaster/milkgreen-skill](https://github.com/colourfulmaster/milkgreen-skill)，
> **CC-BY-NC-4.0，禁止商用**。自用、学习、当作品集没问题；要对外收费必须换成原创角色
> ——格式可以照抄，内容必须重写。

## 已知限制

| 问题 | 说明 |
|---|---|
| 没有测试 | 压缩、摘要、装配出错是**静默**的（AI 莫名忘事），最该补 |
| 人设两处不同步 | 改 `persona/*.md` 不会自动生效，得手动提炼进表 |
| 没有长期记忆 | 跨会话只靠一段摘要，记不住「你是谁」 |
| 预算不变量没算人设 | 人设变大时压缩触发偏晚，期间历史会被静默裁剪 |

## 文档

| 文件 | 内容 |
|---|---|
| `docs/api.md` | 接口契约、业务码、curl 契约测试 |
