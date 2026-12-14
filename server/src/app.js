// 组装层：只挂中间件和路由，不写业务。
// 接口契约见 docs/api.md —— 改接口时两边一起改。

import express from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import chatRouter from './routes/chat.js';
import messagesRouter from './routes/messages.js';
import authRouter from './routes/auth.js';
import personaRouter from './routes/persona.js';
import ttsRouter from './routes/tts.js';
import consoleRouter from './routes/console.js';
import settingsRouter from './routes/settings.js';
import { attachUser } from './middleware/auth.js';
import { success, fail, CODE } from './http/respond.js';
import { config } from './config/index.js';
import { getSettings } from './db/settings.js';

const app = express();

app.use(express.json({ limit: '100kb' })); // 解析 JSON 请求体，超限交给下面的错误处理

app.use(attachUser); // 先解析登录态，后面所有路由都能用 req.user

// 公开配置：前端用它渲染输入上限等，避免前后端各写一份常量
app.post('/api/config', (_req, res) => {
    const saved = getSettings();
    success(res, {
        maxInputChars: config.context.maxMessageChars,
        models: config.models, // [{ key, id, label }]
        model: config.model, // 配置里的默认模型 id
        chatModel: saved.chat_model ?? config.model, // 控制台保存过的 DeepSeek 模型
        ttsModels: config.tts.models, // [{ id, label }]
        ttsModel: saved.tts_model ?? config.tts.model, // 控制台保存过的 TTS 模型
    });
});

app.use('/api/auth', authRouter); // 登录 / 回调 / 我是谁 / 登出
app.use('/api/chat', chatRouter); // 聊天（流式）
app.use('/api/messages', messagesRouter);
app.use('/api/persona', personaRouter); // 角色卡（单例）
app.use('/api/tts', ttsRouter); // 语音合成（Fish Audio）
app.use('/api/console', consoleRouter); // 控制台：裸模型 / 不套角色卡，不写库
app.use('/api/settings', settingsRouter); // 控制台保存的模型设置

// 生产环境：托管前端构建产物（web/dist）。非 /api 的 GET 一律返回 index.html（SPA）。
// 没有 dist 时跳过（本地开发走 vite dev，不需要这一段）。
const WEB_DIST = join(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
if (existsSync(WEB_DIST)) {
    app.use(express.static(WEB_DIST));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(join(WEB_DIST, 'index.html')));
}

// 兜底：未知接口
app.use((_req, res) => fail(res, 404, CODE.NOT_FOUND, '接口不存在'));

// 兜底：任何异常都收敛成 JSON 信封，不把 Express 默认的 HTML 错误页漏出去
app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') return fail(res, 400, CODE.BAD_JSON, '请求体不是合法 JSON');
    if (err?.type === 'entity.too.large') return fail(res, 413, CODE.TOO_LARGE, '请求体过大');
    console.error('[unhandled]', err);
    fail(res, 500, CODE.INTERNAL, '服务内部错误');
});

export default app;
