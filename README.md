# AI Chat

一个「有人设、能记住、会说人话」的 AI 角色聊天应用。
**Vue 3 + Vite** 前端，**Express + SQLite** 后端，模型走 DeepSeek，语音走 Fish Audio。

> 「明前奶绿」只是当前使用的角色卡，换成任何角色都行（见「角色卡」）。

## 现在有什么

| 能力 | 状态 | 位置 |
|---|---|---|
| 流式对话（SSE） | ✅ | `routes/chat.js` + `services/llm.js` |
| 多用户 + GitHub 登录 | ✅ | `routes/auth.js` |
| 历史持久化（SQLite） | ✅ | `db/dao/messages.js` |
| 超长对话压缩 | ✅ | `services/context.js` |
| 角色卡 | ✅ | `persona` 表 |
| 语音（Fish Audio） | ✅ | `services/tts.js`，每条回复点喇叭才播 |
| 控制台（裸模型 / 直读语音） | ✅ | `routes/console.js` + `web/src/views/ConsoleView.vue`，页面右上角「控制台」或 `#console` |
| 长期记忆 | ❌ | `../companion/` 有 Python 原型，待移植 |
| 世界书 / 按需设定 | ❌ | — |
| 自动测试 | ❌ | — |

## 快速开始

```bash
# 后端 → http://localhost:3100
cd server && npm install && npm run db:init && npm run dev

# 前端 → http://localhost:5174（打开这个，不是 3100）
cd web && npm install && npm run dev
```

配置 key（环境变量优先，其次 `server/config/config.js`，该文件已 gitignore）：

```bash
export DEEPSEEK_API_KEY=sk-xxxx
export FISH_API_KEY=xxx  FISH_MODEL_ID=xxx    # 不配则 /api/tts 返回 503，不影响文字
export FISH_TTS_MODEL=s3-pro-free             # 引擎模型，默认 s3-pro-free（$0，fair-use 限额）
export GITHUB_CLIENT_ID=xxx  GITHUB_CLIENT_SECRET=xxx
```

Fish Audio 的引擎模型走 **`model` 请求头**（不是 body 字段，放 body 会被忽略）：

| 值 | 价格 | 说明 |
|---|---|---|
| `s3-pro-free` | $0 | 同款 S3 模型，fair-use 限额，无 TTFA/ZDR 保障。开发和自用用这个 |
| `s3-pro` | $15 / 百万 UTF-8 字节 | 官方推荐生产模型 |
| `s2.1-pro` / `drama-3` | 见官网 | drama-3 支持可导演的情感指令 |

> 不传 `model` 头时接口照样返回 200，但用的是哪个模型、怎么计费都**没有文档说明**（ASR 那边缺省是静默回落旧模型），所以代码里显式发了。`latency: "low"` 在 `s3-pro-free` 上不可用（服务端会静默降级，不报错）。

| 命令 | 位置 | 作用 |
|---|---|---|
| `npm run dev` | server / web | 开发（后端 `--watch` 自动重启） |
| `npm run db:init` | server | 建表 / 补列，可重复执行 |
| `npm run db:tables` | server | 看表名、行数、最近 5 条消息 |
| `npm run db:reset` | server | 删库重建 |

## 目录结构

```
agent/
├── web/                  Vue 3 + Vite（5174）
│   └── src/              api.js（后端调用唯一出口）· views/ChatView.vue
├── server/               Express（3100）
│   ├── config/config.js  本地配置（含 key，gitignore）
│   └── src/
│       ├── app.js  server.js   入口：组装 / 监听
│       ├── http/               公共件：respond（信封）· fetch-json · curl
│       ├── routes/             路由：只做参数校验 + 转发
│       ├── services/           业务：llm · persona · context · tts · tokens
│       ├── middleware/         auth · cookies
│       ├── db/                 数据层：index（连接）· schema（建表）· inspect · dao/
│       └── config/             配置：index · context（上下文参数）
└── docs/                  api.md（接口契约）· SOUL.md + SKILL.md（角色素材，不进上下文）
```

**依赖方向是单向的**：`routes → services → db/dao → db/index`。
连接、建表、DAO 都归数据层，统一放在 `db/` 下，不往业务层反向依赖。

**读代码的顺序**：`app.js`（有哪些路由）→ `routes/chat.js`（一次请求全流程）→ `services/context.js`（上下文与压缩）→ `services/persona.js`（人设）→ `web/src/api.js`。

## 设计要点

**上下文由「块」拼成**（`services/context.js`）。每块只回答两件事：要不要出内容、占多少 token。
加新能力＝往列表里加一行，不用改装配逻辑。

```
BEFORE_HISTORY:  [persona] [longterm] [day…] [state] [worldbook?] [memory?]
                 [history]                              ← 唯一可裁的块
AFTER_HISTORY:   [tail]
```

实际发给模型的样子：

```
[system]          人设 + 示例              ← persona
[system]          更早的对话摘要            ← longterm，有才出
[system]          【12-10 的对话摘要】      ← day，最近 4 天各一块
[system]          当前状态                 ← state
[user/assistant]  最近原文                 ← history，超预算从最老的问答开始丢
[system]          末尾复述（tail_prompt）   ← tail，压到最后防稀释
```

**只有 history 可裁**：人设裁了没人格，摘要裁了失忆，状态裁了不知道今天几号、
她也失去了生活节奏，复述裁了压不住助手腔 —— 它们必须保底。
固定块先占预算，剩下的才给历史。

**摘要按天分段**（`services/context.js` 的 `doCompact`）：

```
segments[0..3]   最近 4 天，每天一段，细节多（≤200 字/天）
summary          更早的全部，压成一两百字
```

超出 4 天的老段并进 `summary`。**这是「会话分段」的落地方式**——不建 conversations 表、
不加会话列表，用户无感，但记忆有了时间结构。

为什么不用「一段跨天的大摘要」：那样会把「昨天吃了什么、怎么吐槽的」抹平成
「用户最近在忙项目」。所以按天摘要的 prompt 明确要求**保留具体细节**，不许抽象化。

**当前状态**（`services/persona-state.js`）：把静态人设变成有生活节奏的人。

```
当前状态：周五 04:29（凌晨）· 本该睡了，还在床上刷手机 · 困得不行
此刻的说话方式：困到懒得组织句子，回得很短，能敷衍就敷衍，别展开
```

状态**全部由真实时钟推导，不落库**：时段（凌晨/清晨/上午/中午/下午/傍晚/深夜）、
活动（花店 / 吃饭 / 在家 / 熬夜）、体力，外加一句「此刻该怎么说话」。

- 为什么推导而不是随机：真人状态是连续有因果的，凌晨四点不该精神饱满，下午站了半天该累
- 为什么要带「说话方式」：只给状态不给语气提示，它就只是装饰，影响不到输出
- 为什么暂不落库：时间/时段/活动都是时钟的函数，存了反而要处理「多久更新一次」。
  心情要是做成「被骂下滑、被夸回升」，才需要 `persona_state` 表 + 回归基线

**滚动摘要**（`services/context.js`）：保留最近 24 条原文，更早的压成一段摘要，覆盖位置记在
`conversation_state.summary_until_id`。异步、幂等、带并发锁，失败只记日志，不阻塞回复。

**滚动摘要**（`services/context.js`）：保留最近 24 条原文，更早的压成一段摘要，覆盖位置记在
`conversation_state.summary_until_id`。异步、幂等、带并发锁，失败只记日志，不阻塞回复。

**关键不变量**（启动时校验，破坏会告警）：预算 > 触发阈值 + 摘要 + 保留区 + **人设**。
破坏了会出现「还没被摘要就被裁掉」的消息 —— 表现为 AI 莫名忘事，且没有任何报错。

**参数**都在 `config/context.js`，可用环境变量覆盖：

| 配置 | 环境变量 | 默认 |
|---|---|---|
| 单次输入上限 | `MAX_INPUT_TOKENS` | 24000 |
| 压缩保留条数 | `RECENT_MESSAGES` | 24 |
| 压缩触发阈值 | `COMPACT_TRIGGER_TOKENS` | 18000 |
| 摘要输出上限 | `SUMMARY_MAX_TOKENS` | 800 |
| 单条消息字符上限 | `MAX_MESSAGE_CHARS` | 2000 |

**数据模型**：五张表。`users`（`github_id` 做唯一键，改名字不丢账号）、`sessions`（不存 GitHub
token）、`messages`、`conversation_state`（摘要 + 游标）、`persona`（单例）。建表见 `db/schema.js`。

## 角色卡

人设分两处，**只有第二处进上下文**：

| 位置 | 是什么 | 进上下文？ |
|---|---|---|
| `docs/SOUL.md` + `docs/SKILL.md` | 编写用的完整设定（约 1.8 万字） | ❌ |
| `persona` 表：`prompt` + `examples` + `tail_prompt` | 运行时实际使用的版本 | ✅ |

不直接塞源文件的原因：实测每轮约 11k token、占 45% 上下文预算，且规则太多时模型只会抓住
最突出的两三个特征，绝大多数不生效。

改人设流程：**改 `server/src/db/seed-persona.js` → `npm run persona:seed` → 重启**（幂等，可反复执行）。
启动日志会打印当前用量：

```
[persona] 已加载「明前奶绿」：人设 196 token · 20 条示例 · 末尾复述 127 token
```

**示例是风格的真正载体**，不是人设描述。模型学的是分布，不是形容词 ——
给它三条 50 字的样本，写一百遍「短句为主」也压不住。所以 `seed-persona.js` 里
20 条示例全部压在 **8~25 字**（平均 10 字），覆盖日常 / 被夸 / 越界 / 重复追问 / 冷场。

**`tail_prompt` 装的是硬规则**，放在历史之后（权重最高的位置），全是「禁止」：
限长度、禁书面词、禁把话头交还给用户、被重复追问要不耐烦。

> ⚠️ **许可证**：`SOUL.md` / `SKILL.md` 来自
> [colourfulmaster/milkgreen-skill](https://github.com/colourfulmaster/milkgreen-skill)，
> **CC-BY-NC-4.0，禁止商用**。自用 / 学习 / 当作品集可以；要对外收费必须换成原创角色。

## 🚧 上线前必做（P0）

这些不解决，**不要开放给别人用**。按风险排序：

| # | 问题 | 现状 | 风险 | 修法 |
|---|---|---|---|---|
| 1 | 角色卡接口没有权限控制 | `POST /api/persona/save` 只校验登录（`routes/persona.js:24`） | `persona` 是**全局单例**，任何人登录后都能改掉所有人看到的角色；还能借此让服务输出违规内容，导致账号被封 | 加 `ADMIN_GITHUB_ID` 环境变量 + `requireAdmin` 中间件；或只允许本机调用 |
| 2 | 没有任何限流 | `/api/chat`、`/api/tts` 裸奔 | `/api/chat` 每次烧一次模型调用，`/api/tts` 按字符计费（更贵）。一个 20 行脚本就能跑光额度 | `express-rate-limit`，按 IP + userId 双维度；TTS 单独设更严的额度与日上限 |
| 3 | `/api/persona` 公开返回完整 prompt | `routes/persona.js:20` 不需要登录 | 角色扮演产品里 **prompt 就是核心资产**，一抓就全有 | 公开接口只返回 `name` / `avatar`；`prompt` 只给登录且是管理员的请求 |

> 补充：开放注册前还要准备**内容审核**（模型输出兜底过滤），否则用户诱导出违规内容，
> 责任在服务方。

## 已知限制

| 问题 | 说明 |
|---|---|
| 没有测试 | 压缩、摘要、装配出错是**静默**的（AI 莫名忘事），最该补 |
| 人设两处不同步 | 改 `docs/SOUL.md`、`SKILL.md` 不会自动生效，得手动提炼进表 |
| 没有长期记忆 | 跨会话只靠一段摘要，记不住「你是谁」 |
| 换网关风险 | 一次请求里有 2–3 条 `system` 消息（人设 / 摘要 / 复述），部分 OpenAI 兼容网关只认第一条 |

## 文档

| 文件 | 内容 |
|---|---|
| `docs/api.md` | 接口契约、业务码、curl 契约测试 |
