// TTS：文字 → 语音（Fish Audio），带文本清洗和磁盘缓存。
// 未配置 key 或服务不可用时抛 TtsUnavailable，路由转成 503，不影响文字聊天。

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from '../config/index.js';
import { curlRequest } from '../http/curl.js';

const CACHE_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../data/tts-cache');

export class TtsUnavailable extends Error {}

// 舞台提示 → 真实感叹词；模型输出里常有，TTS 读不出来
const REPLACEMENTS = [
    ['（笑死）', '哈哈哈哈'],
    ['（笑）', '哈哈哈'],
    ['（偷笑）', '嘿嘿嘿'],
    ['（苦笑）', '呵'],
    ['（叹气）', '唉'],
    ['（无语）', '啧'],
    ['（不屑）', '切'],
    ['（思考）', '嗯'],
    ['（惊讶）', '啊'],
    ['（哭）', '呜呜'],
    ['（咳嗽）', '咳咳'],
];

/** 清洗成 TTS 能读的文字：语气标记转感叹词，去掉括号动作和 Markdown 符号 */
export function cleanTtsText(text = '') {
    let out = text;
    for (const [from, to] of REPLACEMENTS) out = out.split(from).join(to);

    return out
        .replace(/[（【\[][^）】\]]*[）】\]]/g, '')
        .replace(/\([^)]*\)/g, '')
        .replace(/\*{1,3}/g, '')
        .replace(/[*#`>_~]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/([唉啧切]){2,}/g, '$1');
}

/** 合成语音，返回音频 Buffer。相同文本命中磁盘缓存，避免重复计费。 */
export async function synthesize(text, opts = {}) {
    const clean = cleanTtsText(text);
    if (!clean) throw new TtsUnavailable('没有可朗读的内容');

    const { apiUrl, apiKey, modelId, format } = config.tts;
    // 传了就用传的（控制台里能切），否则用配置里的默认值
    const model = opts.model || config.tts.model;
    if (!apiKey) throw new TtsUnavailable('未配置 TTS key（FISH_API_KEY）');
    if (!modelId) throw new TtsUnavailable('未配置音色模型（FISH_MODEL_ID）');
    if (!model) throw new TtsUnavailable('未配置 TTS 引擎模型（FISH_TTS_MODEL）');

    mkdirSync(CACHE_DIR, { recursive: true });
    // 换引擎模型（s3-pro ↔ s3-pro-free）音质和断句会变，缓存必须跟着分桶
    const hash = createHash('sha1').update(`${model}|${modelId}|${clean}`).digest('hex');
    const cacheFile = join(CACHE_DIR, `${hash}.${format}`);
    if (existsSync(cacheFile)) return readFileSync(cacheFile);

    const body = JSON.stringify({
        text: clean,
        reference_id: modelId,
        format,
        latency: config.tts.latency,
    });

    // 配了代理就直接走 curl：Node 的 fetch 不读系统代理，先 fetch 再回退会白等一次超时
    const buf = config.tts.proxy
        ? await viaCurl(apiUrl, body, model)
        : await viaFetch(apiUrl, apiKey, model, body);

    if (buf[0] === 0x7b) { // 以 '{' 开头的是 JSON 错误体，不能当音频缓存
        throw new TtsUnavailable(`TTS 返回了错误内容：${buf.toString('utf8').slice(0, 200)}`);
    }

    writeFileSync(cacheFile, buf);
    return buf;
}

async function viaFetch(apiUrl, apiKey, model, body) {
    try {
        const res = await fetch(`${apiUrl}/v1/tts`, {
            method: 'POST',
            headers: {
                authorization: `Bearer ${apiKey}`,
                'content-type': 'application/json',
                model, // 引擎模型走请求头，不放在 body 里（放 body 会被忽略）
            },
            body,
            signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) {
            const detail = (await res.text().catch(() => '')).slice(0, 200);
            throw new TtsUnavailable(`TTS 返回 HTTP ${res.status}：${detail}`);
        }
        return Buffer.from(await res.arrayBuffer());
    } catch (e) {
        if (e instanceof TtsUnavailable) throw e;
        throw new TtsUnavailable(`连不上 TTS 服务：${e.message}`);
    }
}

// 走本机代理时用。curl 的实现在 curl.js，和 GitHub OAuth 的兜底共用一份。
async function viaCurl(apiUrl, body, model) {
    try {
        const { status, body: payload } = await curlRequest(`${apiUrl}/v1/tts`, {
            method: 'POST',
            headers: {
                authorization: `Bearer ${config.tts.apiKey}`,
                'content-type': 'application/json',
                model,
            },
            body,
            proxy: config.tts.proxy,
            timeoutMs: 60_000,
        });

        if (status !== 200) {
            throw new TtsUnavailable(`TTS 返回 HTTP ${status}：${payload.toString('utf8').slice(0, 300)}`);
        }
        if (!payload.length) throw new TtsUnavailable('TTS 返回空内容');
        return payload;
    } catch (e) {
        if (e instanceof TtsUnavailable) throw e;
        throw new TtsUnavailable(`TTS 请求失败（经代理 ${config.tts.proxy}）：${e.message}`);
    }
}
