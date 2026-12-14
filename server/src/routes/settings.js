// POST /api/settings —— 控制台里的模型设置（DeepSeek 用哪个、TTS 用哪个）。
//
// 存到 settings 表，重启也还在。读不在这个路由：前端用 POST /api/config 拿当前值。
//
// 参数：
//   chatModel  deepseek-flash / deepseek-v4-pro
//   ttsModel   s3-pro-free / s3-pro
// 两个都可选，传哪个改哪个。

import { Router } from 'express';
import { success, fail, CODE } from '../http/respond.js';
import { requireUser } from '../middleware/auth.js';
import { config, resolveModel } from '../config/index.js';
import { setSetting, getSettings } from '../db/settings.js';

const router = Router();

router.post('/', requireUser, (req, res) => {
    const { chatModel, ttsModel } = req.body ?? {};

    if (chatModel !== undefined) {
        const resolved = resolveModel(chatModel);
        if (!resolved) return fail(res, 400, CODE.BAD_PARAM, '不支持的 chatModel');
        setSetting('chat_model', resolved);
    }

    if (ttsModel !== undefined) {
        const allowed = new Set(config.tts.models.map((m) => m.id));
        if (!allowed.has(ttsModel)) return fail(res, 400, CODE.BAD_PARAM, '不支持的 ttsModel');
        setSetting('tts_model', ttsModel);
    }

    const saved = getSettings();
    success(res, {
        chatModel: saved.chat_model ?? config.model,
        ttsModel: saved.tts_model ?? config.tts.model,
    });
});

export default router;
