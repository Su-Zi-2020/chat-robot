// POST /api/chat —— 把模型的流式输出转发给前端。
// 帧格式：{"type":"start"} / {"delta":"…"} / {"type":"done"} / {"type":"error","message":"…"}

import { Router } from 'express';
import { fail, CODE } from '../http/respond.js';
import messagesDAO from '../db/dao/messages.js';
import { buildContext, compactIfNeeded } from '../services/context.js';
import { streamModel, UpstreamError } from '../services/llm.js';
import { requireUser } from '../middleware/auth.js';
import { config, resolveModel } from '../config/index.js';
import { getSetting } from '../db/settings.js';

const router = Router();

router.post('/', requireUser, async (req, res) => { // 主流程：校验 → 建流 → 转发 → 落库
    const raw = req.body?.text;

    if (typeof raw !== 'string') {
        return fail(res, 400, CODE.BAD_PARAM, 'text 必须是字符串');
    }

    const text = raw.trim();
    if (!text) return fail(res, 400, CODE.BAD_PARAM, 'text 不能为空');
    if ([...text].length > config.context.maxMessageChars) {
        return fail(res, 400, CODE.BAD_PARAM, `text 过长（上限 ${config.context.maxMessageChars} 字）`);
    }

    // 模型优先级：请求里传的 > 控制台保存的设置 > 配置默认值
    const requestedModel = req.body?.model;
    const pickedModel = requestedModel
        ? resolveModel(requestedModel)
        : resolveModel(getSetting('chat_model') ?? config.model);
    if (requestedModel && !pickedModel) {
        return fail(res, 400, CODE.BAD_PARAM, '不支持的 model');
    }

    // 装配上下文：摘要 + 最近原文（按 token 预算裁剪，见 services/context.js）
    const history = buildContext(req.user.id);
    const messages = [...history, { role: 'user', content: text }];

    // 客户端断开（关页面 / 取消）时中断上游请求，避免白烧 token
    const controller = new AbortController();
    res.on('close', () => {
        if (!res.writableEnded) controller.abort(); // 正常结束时 writableEnded 为 true
    });

    // 本轮 token 用量 + 结束原因（流结束时由 llm.js 回调填入），用于成本统计与诊断
    let usage = null;
    let finishReason = '';

    const stream = streamModel({
        messages,
        signal: controller.signal,
        model: pickedModel,
        onUsage: (u) => {
            usage = u;
        },
        onFinish: (r) => {
            finishReason = r;
        },
    });

    // 先拉第一帧再建连：这样上游失败时还能返回 JSON 信封
    let first;
    try {
        first = await stream.next();
    } catch (e) {
        if (e instanceof UpstreamError) {
            return fail(res, e.status, CODE.UPSTREAM, e.message);
        }
        return fail(res, 500, CODE.INTERNAL, '模型调用失败');
    }

    // 上游可用，切成 SSE
    res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no', // 让 nginx 不要缓冲，否则流式会变成一次性吐
    });

    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`); // 发一帧
    send({ type: 'start' });

    let reply = ''; // 累积完整回复，结束后落库

    try {
        if (!first.done && first.value) {
            reply += first.value;
            send({ delta: first.value });
        }

        for await (const delta of stream) {
            reply += delta;
            send({ delta });
        }

        // 空回复：推理模型可能把 max_tokens 全花在思考上（实测 maxTokens=20 时正文为空）。
        // 这种情况绝不能写进历史，否则会留下一条空消息污染后续所有装配。
        if (!reply.trim()) {
            console.error(
                `[chat] 空回复 user=${req.user.id} finish=${finishReason || '?'} ` +
                    `usage=${JSON.stringify(usage)}`,
            );
            send({ type: 'error', message: '这次没说出话来，再试一次？' });
            return; // finally 会 res.end()
        }

        send({ type: 'done' });

        try {
            messagesDAO.appendExchange(text, reply, req.user.id); // 只有完整答完才成对写历史
        } catch (e) {
            // done 帧已经发出去了，改不了响应；只能记日志，避免"用户以为存了其实没存"
            console.error('[chat] 写入历史失败:', e.message);
        }

        // 异步压缩：不阻塞这次回复，失败也只记日志（下次再压）
        compactIfNeeded(req.user.id).catch((e) => console.error('[context] 压缩失败:', e.message));

        // 一行结构化日志：谁、花了多少 token、回了多长、有没有被截断。没有它就等于盲飞
        console.log(
            `[chat] user=${req.user.id} in=${usage?.prompt_tokens ?? '?'} ` +
                `out=${usage?.completion_tokens ?? '?'} chars=${reply.length} ` +
                `finish=${finishReason || '?'}${finishReason === 'length' ? ' ⚠️被max_tokens截断' : ''}`,
        );
    } catch (e) {
        if (controller.signal.aborted) {
            // 客户端主动断开：不写历史，安静结束
        } else {
            send({ type: 'error', message: e.message ?? '生成中断' }); // 流已开始，只能用帧报错
        }
    } finally {
        res.end();
    }
});

export default router;
