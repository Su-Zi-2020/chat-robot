// 模型调用层：把 OpenAI 兼容接口的 SSE 流，包成一个异步生成器。
// 上层（路由）只需要 for await 拿 delta，不用关心 HTTP 细节。

import { config } from '../config/index.js';

// 上游（模型服务）出错时抛这个，路由据此返回 502 + code 2001
export class UpstreamError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

/**
 * 流式调用模型，逐段产出文本。
 * @param {object} opts
 * @param {Array<{role:string, content:string}>} opts.messages 完整上下文（含本轮用户消息）
 * @param {AbortSignal} [opts.signal] 外部取消信号（客户端断开时中断上游）
 * @param {number} [opts.maxTokens] 单条回复上限（含推理模型的思考 token），默认取 config.streamMaxTokens
 * @param {(usage:object)=>void} [opts.onUsage] 流结束时回调 token 用量（用于成本统计）
 * @param {(reason:string)=>void} [opts.onFinish] 回调结束原因：stop / length（被上限截断）等
 * @yields {string} 增量文本
 */
const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 60_000);

// 换行的处理方式，三档（config.newlineMode / 环境变量 NEWLINE_MODE）：
//
//   truncate —— 发 stop:['\n']，命中就停。**会丢内容**：想列 3 点只剩第 1 点。
//               好处是省 token，且结构上不可能出现列点。
//   strip    —— 不设 stop，生成完后把换行符替换成空格。**内容全留**，
//               但「1. xxx 2. yyy」这种编号会挤在一行里。
//   off      —— 什么都不做。换行原样返回（前端会看到多段）。
//
// 这件事没法两全：想让模型"自己别写列点"只能靠 prompt（示例 + 字数约束），
// 代码层只能在"丢内容"和"保留但难看"之间选。所以做成可切的，用真实对话挑。
const NEWLINE_MODES = new Set(['truncate', 'strip', 'off']);

// 组合"外部取消"和"超时"：客户端断开、或上游挂起，都要能中断
function withTimeout(signal) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    if (!signal) return { signal: timeout, isTimeout: () => timeout.aborted };
    return { signal: AbortSignal.any([signal, timeout]), isTimeout: () => timeout.aborted };
}

export async function* streamModel({
    messages,
    signal: outerSignal,
    model,
    maxTokens = config.streamMaxTokens,
    newlineMode = config.newlineMode,
    onUsage,
    onFinish,
}) {
    if (!config.apiKey) {
        throw new UpstreamError('服务端没有配置 API key（环境变量 DEEPSEEK_API_KEY 或 server/config/config.js）', 500);
    }

    // 传了不认识的值就当 strip，别让配错导致行为不明
    const mode = NEWLINE_MODES.has(newlineMode) ? newlineMode : 'strip';

    const { signal, isTimeout } = withTimeout(outerSignal);

    let res;
    try {
        res = await fetch(`${config.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${config.apiKey}`,
            },
            body: JSON.stringify({
                model: model ?? config.model,
                messages,
                stream: true,
                max_tokens: maxTokens,
                // 流式默认不返回用量，要显式要一次（最后一帧带 usage）
                stream_options: { include_usage: true },
                // 只有 truncate 模式才发停用符；strip/off 要让模型把话说完
                stop: mode === 'truncate' ? ['\n'] : undefined,
            }),
            signal,
        });
    } catch (e) {
        if (isTimeout()) throw new UpstreamError(`模型响应超时（${TIMEOUT_MS / 1000}s）`, 504);
        if (e.name === 'AbortError') throw e; // 客户端主动取消，交给上层忽略
        throw new UpstreamError(`连不上模型服务：${e.message}`, 502);
    }

    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new UpstreamError(`模型返回 HTTP ${res.status}：${body.slice(0, 200)}`, 502);
    }

    // 两层缓冲，缺一不可：
    // 字节层 —— 中文可能被网络切成两半，TextDecoder 的 stream 会暂存不完整字节
    // 帧层   —— 一行 SSE 可能跨多个 chunk，按 \n 切完剩下的留回 buf
    let buf = '';
    const decoder = new TextDecoder();

    for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });

        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);

            if (!line.startsWith('data:')) continue; // 心跳行、空行

            const data = line.slice(5).trim();
            if (data === '[DONE]') return; // OpenAI 约定的结束标记

            try {
                const json = JSON.parse(data);
                const choice = json.choices?.[0];
                const delta = choice?.delta?.content;
                if (delta) {
                    if (mode === 'strip') {
                        // 内容全留，只把换行压成一个空格。
                        // 前后空白一起吃掉，避免「搬花  \n  吃饭」变成三个空格 ——
                        // 前端 .bubble 是 white-space:pre-wrap，多余空格会真的显示出来。
                        const flat = delta.replace(/\s*\n\s*/g, ' ').replace(/ {2,}/g, ' ');
                        if (flat) yield flat;
                    } else if (mode === 'truncate') {
                        // 客户端兜底：万一网关忽略了 stop，这里也把换行之后砍掉
                        const nl = delta.indexOf('\n');
                        if (nl !== -1) {
                            if (nl > 0) yield delta.slice(0, nl);
                            return; // 命中换行 → 结束本轮（for-await 退出时会 cancel 响应体）
                        }
                        yield delta;
                    } else {
                        yield delta; // off：原样
                    }
                }
                if (choice?.finish_reason && onFinish) onFinish(choice.finish_reason);
                // 开了 stream_options.include_usage 后，最后一帧 choices 为空、只带 usage
                if (json.usage && onUsage) onUsage(json.usage);
            } catch {
                // 非 JSON 行（部分网关会插注释），跳过
            }
        }
    }
}


/**
 * 非流式调用（摘要等内部任务用）。不走 SSE，一次性拿结果。
 * @returns {Promise<string>}
 */
export async function complete({ messages, maxTokens = 800, signal: outerSignal, model }) {
    if (!config.apiKey) throw new UpstreamError('服务端没有配置 API key', 500);

    const { signal, isTimeout } = withTimeout(outerSignal);

    let res;
    try {
        res = await fetch(`${config.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
            body: JSON.stringify({ model: model ?? config.summaryModel, messages, max_tokens: maxTokens, temperature: 0.3 }),
            signal,
        });
    } catch (e) {
        if (isTimeout()) throw new UpstreamError(`摘要请求超时（${TIMEOUT_MS / 1000}s）`, 504);
        if (e.name === 'AbortError') throw e;
        throw new UpstreamError(`摘要请求失败：${e.message}`, 502);
    }
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new UpstreamError(`摘要请求失败 HTTP ${res.status}：${body.slice(0, 200)}`, 502);
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() ?? '';
}
