// POST /api/console/chat —— 控制台专用：直接问模型，不套角色卡。
//
// 和 /api/chat 的区别（这几条就是"干净输出"的全部含义）：
//   · 不读 persona（prompt / examples / tail）
//   · 不读历史、不读长期记忆、不读状态和世界书
//   · 不写数据库 —— 测完不留痕迹，不污染真实对话
//   · newlineMode 固定 'off'，原样返回，不被"换行即停"截断
//
// system 是可选的：留空 = 只发一条 user 消息，这才是真正的"原本输出"。
// 想对比"加一句话会怎样"就在前面填，比如「只回一句话」。

import { Router } from 'express';
import { fail, CODE } from '../http/respond.js';
import { streamModel, UpstreamError } from '../services/llm.js';
import { requireUser } from '../middleware/auth.js';
import { resolveModel } from '../config/index.js';

const router = Router();

const MAX_TEXT = 4000; // 比对话页宽松，测试时常贴长段
const MAX_SYSTEM = 2000;

router.post('/chat', requireUser, async (req, res) => {
    const raw = req.body?.text;
    if (typeof raw !== 'string') return fail(res, 400, CODE.BAD_PARAM, 'text 必须是字符串');

    const text = raw.trim();
    if (!text) return fail(res, 400, CODE.BAD_PARAM, 'text 不能为空');
    if ([...text].length > MAX_TEXT) {
        return fail(res, 400, CODE.BAD_PARAM, `text 过长（上限 ${MAX_TEXT} 字）`);
    }

    const system = typeof req.body?.system === 'string' ? req.body.system.trim().slice(0, MAX_SYSTEM) : '';

    const pickedModel = resolveModel(req.body?.model);
    if (req.body?.model && !pickedModel) {
        return fail(res, 400, CODE.BAD_PARAM, '不支持的 model');
    }

    // 唯一和对话页一样的地方：只有这两条消息，没有别的
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: text });

    const controller = new AbortController();
    res.on('close', () => {
        if (!res.writableEnded) controller.abort();
    });

    let usage = null;
    let finishReason = '';

    const stream = streamModel({
        messages,
        signal: controller.signal,
        model: pickedModel,
        newlineMode: 'off', // 原样输出，别让"换行即停"砍掉后半段
        onUsage: (u) => {
            usage = u;
        },
        onFinish: (r) => {
            finishReason = r;
        },
    });

    // 先拉第一帧，这样上游挂了还能回 JSON 信封而不是半个 SSE
    let first;
    try {
        first = await stream.next();
    } catch (e) {
        if (e instanceof UpstreamError) return fail(res, e.status, CODE.UPSTREAM, e.message);
        return fail(res, 500, CODE.INTERNAL, '模型调用失败');
    }

    res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
    });

    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    send({ type: 'start' });

    let reply = '';
    try {
        if (!first.done && first.value) {
            reply += first.value;
            send({ delta: first.value });
        }

        for await (const delta of stream) {
            reply += delta;
            send({ delta });
        }

        // usage / finish 一起回给前端：控制台要显示 token 和是否被截断
        send({ type: 'done', usage, finish: finishReason || null, chars: [...reply].length });
        console.log(
            `[console] user=${req.user.id} system=${system ? 'yes' : 'no'} ` +
                `in=${usage?.prompt_tokens ?? '?'} out=${usage?.completion_tokens ?? '?'} ` +
                `chars=${[...reply].length} finish=${finishReason || '?'}`,
        );
    } catch (e) {
        if (!controller.signal.aborted) {
            send({ type: 'error', message: e.message ?? '生成中断' });
        }
    } finally {
        res.end();
    }
});

export default router;
