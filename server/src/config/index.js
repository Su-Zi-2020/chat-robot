// 配置读取：环境变量优先，其次读本地 config/config.js（该文件已被 gitignore）。
// 部署时用环境变量；本地开发可以写 config.js，仓库里永远不留 key。

import { contextConfig } from './context.js';

let fileConfig = {};
try {
    // 动态 import：文件不存在时抛错，这里吞掉，退回环境变量
    const mod = await import('../../config/config.js');
    fileConfig = mod.config ?? {};
} catch {
    // 没有本地配置文件是正常情况
}

// 可选模型：key 用于界面展示和请求参数，id 是真正发给 API 的名字。
// 想加模型就在这里加一行；请求里传 key 或 id 都能识别。
const MODELS = [
    { key: 'flash', id: 'deepseek-flash', label: 'Flash · 快' },
    { key: 'pro', id: 'deepseek-v4-pro', label: 'V4 Pro · 聪明' },
];

function pickModel(value) {
    if (value === 'deepseek-chat') return MODELS[0]; // 旧配置的别名
    return MODELS.find((m) => m.key === value || m.id === value) ?? MODELS[0];
}

/** 把请求里的 key 或 id 解析成模型 id；不认识返回 null */
export function resolveModel(value) {
    if (!value) return null;
    if (value === 'deepseek-chat') return MODELS[0].id; // 旧配置的别名
    const hit = MODELS.find((m) => m.key === value || m.id === value);
    return hit ? hit.id : null;
}

const defaultModel = pickModel(process.env.API_MODEL ?? fileConfig.model ?? 'flash');

export const config = {
    apiKey: process.env.DEEPSEEK_API_KEY ?? fileConfig.apiKey ?? '',
    baseUrl: (process.env.API_BASE_URL ?? fileConfig.baseUrl ?? 'https://api.deepseek.com/v1').replace(/\/+$/, ''), // 去掉结尾斜杠，拼路径不会出现 //
    models: MODELS, // 可选模型列表（前端下拉用）
    model: defaultModel.id, // 默认模型
    summaryModel: process.env.SUMMARY_MODEL ?? 'deepseek-flash', // 摘要用便宜模型
    context: contextConfig, // 上下文与压缩参数，见 config/context.js

    // 单条回复的 token 安全上限（防跑飞，不是精确长度开关）。
    // 注意：当前模型是推理模型，max_tokens 是「思考 + 正文」共用的预算。
    // 实测 reasoning 波动很大（55~296 token），设小了正文会被挤成空 —— 后端已把
    // 空回复转成 error 帧且不写历史。想控制回复长短，主要靠 prompt 里的硬约束。
    streamMaxTokens: Number(process.env.STREAM_MAX_TOKENS ?? 800),

    // 回复里的换行怎么处理（详见 services/llm.js 顶部注释）：
    //   'truncate' 到换行就停 —— 省 token，但会把「想列 3 点」砍成只剩 1 点
    //   'strip'    把换行换成空格 —— 内容全留，但列点会挤在一行
    //   'off'      原样返回
    // 用环境变量 NEWLINE_MODE 切，或改这里。
    newlineMode: process.env.NEWLINE_MODE ?? 'truncate',

    // TTS（Fish Audio）：没有配置 key 时 /api/tts 返回 503，不影响文字聊天
    tts: {
        apiUrl: (process.env.FISH_API_URL ?? 'https://api.fish.audio').replace(/\/+$/, ''),
        apiKey: process.env.FISH_API_KEY ?? fileConfig.fish?.apiKey ?? '',
        // 音色模型（reference_id），在 Fish 控制台建 voice 得到的那串 id
        modelId: process.env.FISH_MODEL_ID ?? fileConfig.fish?.modelId ?? '',
        // TTS 引擎模型，走 `model` 请求头（2026-12 起 Fish 改为必填式）。
        //   s3-pro-free  同款 S3 模型，$0，有 fair-use 限额，没有 TTFA/ZDR 保障 —— 开发和自用选它
        //   s3-pro       $15/百万 UTF-8 字节，官方推荐的生产模型
        // 不传的后果：接口仍返回 200，但用的是哪个模型、怎么计费都没有文档说明
        // （ASR 那边缺省会静默回落旧模型），所以这里给个显式默认值。
        model: process.env.FISH_TTS_MODEL ?? fileConfig.fish?.model ?? 's3-pro-free',
        format: process.env.FISH_FORMAT ?? 'mp3',
        proxy: process.env.FISH_PROXY ?? fileConfig.fish?.proxy ?? '', // 例：http://127.0.0.1:7890
        latency: process.env.FISH_LATENCY ?? fileConfig.fish?.latency ?? 'balanced', // balanced = 更快
        // 可选 TTS 引擎模型（控制台里能切）
        //   s3-pro-free  免费，但有 fair-use 限额、没有首字延迟保障 —— 实测首字节 15–20 秒
        //   s3-pro       收费 $15/百万 UTF-8 字节，首字节约 2 秒
        models: [
            { id: 's3-pro-free', label: 'S3 Pro Free（免费 / 慢）' },
            { id: 's3-pro', label: 'S3 Pro（收费 / 快）' },
        ],
    },

    // GitHub OAuth（登录用）
    github: {
        clientId: process.env.GITHUB_CLIENT_ID ?? fileConfig.github?.clientId ?? '',
        clientSecret: process.env.GITHUB_CLIENT_SECRET ?? fileConfig.github?.clientSecret ?? '',
        // 必须和 GitHub OAuth App 里登记的 Redirect URI 完全一致
        callbackUrl: process.env.GITHUB_CALLBACK_URL
            ?? fileConfig.github?.callbackUrl
            ?? 'http://localhost:5174/api/auth/github/callback',
    },
};
