// 用 curl 发请求 —— 只在 fetch 不适用时使用。
//
// 两个场景：
//   1. 本机开了代理类工具（Steam++ / Clash），它做 HTTPS 中间人、用自签证书，
//      而 Node 的 fetch 只信任内置根证书 → UNABLE_TO_VERIFY_LEAF_SIGNATURE。
//      curl 走系统钥匙串（信任它），所以能过。
//   2. 需要显式走某个代理（Node 的 fetch 不读系统代理）。
//
// 生产环境两个都不会命中，normal path 永远是 fetch。

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export class CurlError extends Error {}

/**
 * 发一个请求，返回 { status, body }，body 是 Buffer（可能是 JSON，也可能是音频）。
 *
 * @param {string} url
 * @param {object} [opts]
 * @param {string} [opts.method='GET']
 * @param {Record<string,string>} [opts.headers]
 * @param {string} [opts.body]       已序列化的请求体
 * @param {string} [opts.proxy]      显式代理，如 http://127.0.0.1:7890
 * @param {number} [opts.timeoutMs=20000]
 */
export async function curlRequest(url, opts = {}) {
    const { method = 'GET', headers = {}, body, proxy, timeoutMs = 20_000 } = opts;

    // -w '\n%{http_code}'：把状态码接在响应体后面，一次 curl 同时拿到 body 和 status
    const args = ['-sS', '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000)))];
    if (proxy) args.push('-x', proxy);
    args.push('-X', method);
    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
    if (body) args.push('--data-binary', body);
    args.push('-w', '\n%{http_code}', url);

    let stdout;
    try {
        ({ stdout } = await exec('curl', args, {
            maxBuffer: 32 * 1024 * 1024, // 音频可能到几 MB
            encoding: 'buffer', // 二进制安全
            timeout: timeoutMs + 10_000,
        }));
    } catch (e) {
        const detail = e.stderr?.toString?.().trim() || e.message;
        throw new CurlError(`curl 请求失败：${detail}`);
    }

    // 状态码永远在最后一个 \n 之后（响应体是二进制，但分隔符是我们自己加的）
    const idx = stdout.lastIndexOf(0x0a);
    const status = Number(stdout.subarray(idx + 1).toString('utf8').trim()) || 0;
    const payload = idx >= 0 ? stdout.subarray(0, idx) : stdout;

    return { status, body: payload };
}
