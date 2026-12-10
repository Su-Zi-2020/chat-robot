// JSON 请求：优先 fetch；只在「本机 TLS 中间人」时回退到 curl。
//
// 为什么需要：本机开着代理类工具（Steam++ / Clash 等）时会做 HTTPS 中间人，
// 用自签证书替换真实证书，Node 的 fetch 只信任内置根证书 → fetch failed。
// curl 走系统钥匙串，能过。生产环境不会走到这个分支。
//
// curl 的实现在 `curl.js`（TTS 也复用它，避免维护两份）。

import { curlRequest } from './curl.js';

const TLS_ERRORS = new Set([
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'CERT_HAS_EXPIRED',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
]);

function isTlsError(e) {
    const code = e?.cause?.code ?? e?.code;
    return TLS_ERRORS.has(code);
}

/**
 * 发一个 JSON 请求，返回 { status, json }。
 * 只有 TLS 类错误才回退 curl，其他网络错误原样抛出。
 *
 * @param {string} url
 * @param {{method?:string, headers?:object, body?:string}} opts
 */
export async function requestJson(url, opts = {}) {
    try {
        const res = await fetch(url, opts);
        const json = await res.json().catch(() => null);
        return { status: res.status, json };
    } catch (e) {
        if (!isTlsError(e)) throw e;

        console.warn('[fetch-json] TLS 校验失败，改用 curl 重试:', url, e.cause?.code);
        const { status, body } = await curlRequest(url, opts);

        let json = null;
        try {
            json = JSON.parse(body.toString('utf8'));
        } catch {
            // 非 JSON 响应（网关错误页等），当作没有 body
        }
        return { status, json };
    }
}
