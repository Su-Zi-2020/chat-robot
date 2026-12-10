// 上下文装配（读）与滚动摘要（写）。
// 参数见 config.context；设计说明见根目录 README「核心设计」。

import { config } from '../config/index.js';
import { getDatabase } from '../db/index.js';
import { estimateMessages, estimateTokens } from './tokens.js';
import { complete } from './llm.js';
import { personaMessages } from './persona.js';
import { renderState } from './persona-state.js';

const C = config.context;

// 单条消息过长时截断：保留开头和结尾（信息通常在首尾），中间省略。
// 只作用于历史消息，不影响新输入（新输入由路由校验）。
function clipMessage(content) {
    const limit = C.maxMessageChars;
    const chars = [...content];
    if (chars.length <= limit) return content;

    const head = Math.floor(limit * 0.6);
    const tail = limit - head;
    return (
        chars.slice(0, head).join('') +
        `\n…（中间省略 ${chars.length - limit} 字）…\n` +
        chars.slice(-tail).join('')
    );
}

// 丢掉最老的一问一答。
// 不能直接 slice(2)：一旦历史不成对（旧数据、或将来只存用户消息），
// 会把 assistant 顶到最前面，部分 OpenAI 兼容接口对此会报错或行为异常。
// （导出仅为便于单测）
export function dropOldestExchange(recent) {
    const start = recent.findIndex((m) => m.role === 'user');
    if (start === -1) return recent.slice(1); // 一条 user 都没有，只能逐条丢
    return recent.slice(start + 2); // 连同它前面残留的 assistant 一起丢掉
}

// ---------- 读：摘要状态 ----------
const pad2 = (n) => String(n).padStart(2, '0');

/** 消息时间戳 → 本地日期 'YYYY-MM-DD'（按天分段的依据） */
export function localDate(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 把待压缩的消息按本地日期分组。纯函数，便于单测。 */
export function groupByDay(rows) {
    const map = new Map();
    for (const m of rows) {
        const day = localDate(m.created_at);
        if (!map.has(day)) map.set(day, []);
        map.get(day).push(m);
    }
    return map;
}

function parseSegments(raw) { // 脏数据不炸服务，当没有
    if (!raw) return [];
    try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr)
            ? arr.filter((s) => s && typeof s.date === 'string' && typeof s.text === 'string')
            : [];
    } catch {
        return [];
    }
}

function getState(userId) {
    const db = getDatabase();
    const row = db
        .prepare(`SELECT summary, segments, summary_until_id AS untilId FROM conversation_state WHERE user_id = ?`)
        .get(userId);

    if (!row) return { summary: '', segments: [], untilId: 0 };
    return { summary: row.summary ?? '', segments: parseSegments(row.segments), untilId: row.untilId ?? 0 };
}

// ---------- 装配：块流水线 ----------
//
// 上下文由若干个「块」拼成，每块只回答两件事：要不要出内容、占多少 token。
// 加新能力（世界书、记忆）＝往 BEFORE/AFTER 列表里加一行，不用动装配逻辑。
//
//   [persona] [longterm] [day...] [state] [worldbook?] [memory?]   ← BEFORE_HISTORY
//   [history]                                                      ← 唯一可裁的块
//   [tail]                                                         ← AFTER_HISTORY
//
// 为什么只有 history 可裁：人设裁了没人格，摘要裁了失忆，时间裁了不知道今天几号，
// 复述裁了压不住助手腔 —— 它们都必须保底。

function personaBlock(ctx) {
    return { name: 'persona', messages: [ctx.persona.head] };
}

// 长期摘要：更早的、已经分不清哪天的部分（一两百字）
function longTermBlock(ctx) {
    if (!ctx.state.summary) return null;
    return {
        name: 'longterm',
        messages: [{ role: 'system', content: `以下是更早的对话摘要：\n${ctx.state.summary}` }],
    };
}

// 近期摘要：一天一块，保留「昨天聊了什么」这种细节。
// 这就是「会话分段」的落地方式 —— 不建 conversations 表，按天切，用户无感。
function segmentBlocks(ctx) {
    return ctx.state.segments.map((seg) => ({
        name: `day:${seg.date}`,
        messages: [{ role: 'system', content: `【${seg.date} 的对话摘要】\n${seg.text}` }],
    }));
}

// 状态放在摘要之后：既不打散「人设 + 摘要」这段稳定前缀（前缀缓存），
// 又足够靠前，让模型读本轮输入时已经知道她此刻在干嘛、什么状态。
// 它同时承担了时间指代 —— 没有日期，「今天」「昨天」全部无法解析。
function stateBlock() {
    return { name: 'state', messages: [{ role: 'system', content: renderState() }] };
}

function tailBlock(ctx) {
    if (!ctx.persona.tail) return null;
    return { name: 'tail', messages: [ctx.persona.tail] };
}

const BEFORE_HISTORY = [personaBlock, longTermBlock, segmentBlocks, stateBlock];
const AFTER_HISTORY = [tailBlock]; // 必须压到最后，防长上下文稀释

// 一个工厂可以返回单个 block、null，或 block 数组（按天摘要就是一串）
function renderBlocks(factories, ctx) {
    return factories
        .flatMap((fn) => {
            const out = fn(ctx);
            return Array.isArray(out) ? out : [out];
        })
        .filter((b) => b && b.messages.length);
}

/**
 * 装配发给模型的历史（不含本轮输入）。
 * 顺序由 BEFORE_HISTORY / AFTER_HISTORY 决定，不是写死在函数体里。
 */
export function buildContext(userId) {
    const ctx = { userId, persona: personaMessages(), state: getState(userId) };

    const before = renderBlocks(BEFORE_HISTORY, ctx);
    const after = renderBlocks(AFTER_HISTORY, ctx);

    // 固定块先占预算，剩下的才给历史 —— 这保证任何情况下人设/时间/复述都在
    const fixedTokens =
        estimateMessages(before.flatMap((b) => b.messages)) +
        estimateMessages(after.flatMap((b) => b.messages));

    const history = historyBlock(ctx, C.maxInputTokens - fixedTokens);

    return [...before, history, ...after].flatMap((b) => b.messages);
}

/**
 * 历史块：取摘要之后的【全部】原文，超出预算就从最老的问答开始丢。
 * 它是唯一可裁的块，所以裁剪逻辑只存在于这里。
 */
function historyBlock(ctx, budget) {
    const db = getDatabase();

    // 必须取【全部】，不能只取最后 N 条 —— 否则 until_id 和窗口之间会出现
    // 「既没进摘要、也没发给模型」的空洞，表现为 AI 莫名忘事。
    let recent = db
        .prepare(`SELECT id, role, content FROM messages WHERE user_id = ? AND id > ? ORDER BY id`)
        .all(ctx.userId, ctx.state.untilId);

    // 先截断再算 token：否则估算偏高，会多丢一两轮
    let messages = recent.map(({ role, content }) => ({ role, content: clipMessage(content) }));

    while (messages.length > 2 && estimateMessages(messages) > budget) {
        recent = dropOldestExchange(recent);
        messages = recent.map(({ role, content }) => ({ role, content: clipMessage(content) }));
    }

    return { name: 'history', messages };
}

// ---------- 写：按天压缩 ----------
//
// 为什么按天：一段跨天累积的大摘要会把「昨天聊了什么」抹平 —— 那是聊天里最值钱的细节。
// 现在的结构是「近期按天 + 更早合并」：
//
//   segments[0..3]  最近 4 天，每天一段，细节多（200 字/天）
//   summary         更早的全部，压成一两百字
//
// 超出 4 天的老段会被并进 summary。这就是「会话分段」的落地方式：
// 不建 conversations 表、不加会话列表，用户无感，但记忆有时间结构。

const MAX_DAY_SEGMENTS = 4;

// 正在压缩的 userId：同一用户并发请求时不重复压（省一次 LLM 调用，也避免互相覆盖）
const compacting = new Set();

/**
 * 超过阈值就把「保留区之前」的消息按天压进近期摘要。
 * 幂等：没到阈值直接返回 false；并发安全：同一用户同时只有一个在跑。
 */
export async function compactIfNeeded(userId) {
    if (compacting.has(userId)) return false; // 已经在压了，跳过
    compacting.add(userId);
    try {
        return await doCompact(userId);
    } finally {
        compacting.delete(userId); // 无论成功失败都要解锁，否则这个人以后永远压不了
    }
}

// 按天摘要的 prompt。注意和目标函数相关的两句：
// 「保留具体细节」和「不要抽象成…」—— 摘要最容易做成工具型的「只留有用的」，
// 那样「昨天吃了什么」这类细节会被主动丢掉，而聊天里细节就是记忆。
const DAY_PROMPT =
    '你是对话摘要器。把「某一天」的聊天压成一段中文摘要。规则：\n' +
    '1. 保留具体细节：聊了什么、吃了什么、去了哪、当时的情绪 —— 细节就是记忆，' +
    '不要抽象成「用户最近在忙项目」这种概括；\n' +
    '2. 同一件事以最新说法为准；\n' +
    '3. 不要评价、不加标题、不要改写角色的人格设定；\n' +
    '4. 不超过 200 字。';

const MERGE_PROMPT =
    '你是对话摘要器。把「已有长期摘要」和「更早一天的摘要」合并成一段。规则：\n' +
    '1. 保留长期稳定的东西：用户的事实、约定、关系变化、未完成的事；\n' +
    '2. 细节可以模糊，但人名、约定、答应过的事不能丢；\n' +
    '3. 同一件事以最新说法为准；\n' +
    '4. 不超过 300 字。';

function transcript(rows) {
    return rows.map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.content}`).join('\n');
}

// 单独摘要一天；如果这天已经有摘要（同一天内多次压缩），就在旧摘要上增量更新
async function summarizeDay(prevText, rows) {
    const prompt = [
        { role: 'system', content: DAY_PROMPT },
        {
            role: 'user',
            content:
                (prevText ? `这天已有的摘要：\n${prevText}\n\n` : '') +
                `这天的对话：\n${transcript(rows)}`,
        },
    ];
    return complete({ messages: prompt, maxTokens: C.summaryMaxTokens });
}

// 把最老的一天并进长期摘要
async function mergeLongTerm(longTerm, segment) {
    const prompt = [
        { role: 'system', content: MERGE_PROMPT },
        {
            role: 'user',
            content:
                (longTerm ? `已有长期摘要：\n${longTerm}\n\n` : '') +
                `更早一天的摘要（${segment.date}）：\n${segment.text}`,
        },
    ];
    return complete({ messages: prompt, maxTokens: C.summaryMaxTokens });
}

async function doCompact(userId) {
    const db = getDatabase();
    const { summary, segments, untilId } = getState(userId);

    // 保留区：最近 N 条不动
    const keep = db
        .prepare(`SELECT id FROM messages WHERE user_id = ? AND id > ? ORDER BY id DESC LIMIT ?`)
        .all(userId, untilId, C.recentMessages);

    if (keep.length < C.recentMessages) return false; // 历史还不够多

    const cutoff = Math.min(...keep.map((r) => r.id)) - 1; // 压缩到保留区之前
    if (cutoff <= untilId) return false;

    const older = db
        .prepare(
            `SELECT role, content, created_at FROM messages
             WHERE user_id = ? AND id > ? AND id <= ? ORDER BY id`,
        )
        .all(userId, untilId, cutoff);

    if (older.length < C.minCompactGapMessages) return false; // 间隔太短，不压

    const tokens =
        estimateMessages(older) + estimateTokens(summary) + estimateTokens(JSON.stringify(segments));
    if (tokens < C.compactTriggerTokens) return false; // 没到阈值

    // 1) 按天分组，逐日摘要（同一天已有段就增量更新）
    const byDay = groupByDay(older);
    const nextSegments = [...segments];

    for (const [day, rows] of byDay) {
        const idx = nextSegments.findIndex((s) => s.date === day);
        const prevText = idx >= 0 ? nextSegments[idx].text : '';
        const text = await summarizeDay(prevText, rows);
        if (!text) continue; // 某天失败就跳过这一天，不阻塞其他天
        if (idx >= 0) nextSegments[idx] = { ...nextSegments[idx], text };
        else nextSegments.push({ date: day, text });
    }

    nextSegments.sort((a, b) => a.date.localeCompare(b.date));

    // 2) 超过窗口的最老天，并进长期摘要
    let nextSummary = summary;
    while (nextSegments.length > MAX_DAY_SEGMENTS) {
        const oldest = nextSegments.shift();
        const merged = await mergeLongTerm(nextSummary, oldest);
        if (!merged) {
            nextSegments.unshift(oldest); // 合并失败就还回去，宁可多占预算也别丢记忆
            break;
        }
        nextSummary = merged;
    }

    db.prepare(
        `INSERT INTO conversation_state (user_id, summary, segments, summary_until_id, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET summary = excluded.summary,
             segments = excluded.segments,
             summary_until_id = excluded.summary_until_id, updated_at = excluded.updated_at`,
    ).run(userId, nextSummary, JSON.stringify(nextSegments), cutoff, Date.now());

    console.log(
        `[context] 压缩完成 user=${userId} 覆盖到 id=${cutoff}，` +
            `按天段 ${nextSegments.length} 个（${nextSegments.map((s) => s.date).join(',')}），` +
            `长期摘要 ${estimateTokens(nextSummary)} token`,
    );
    return true;
}
