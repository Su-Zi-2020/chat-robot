// 角色卡：单例（id = 1），进程内缓存，保存后失效重读。
//
// 运行时人设只来自 persona 表。server/persona/SOUL.md、SKILL.md 是「源文件」
// （给人读的完整设定），不进入上下文 —— 要让设定生效，得提炼进 persona 表的
// prompt / examples（走 /api/persona/save，或直接改库）。

import { getDatabase } from '../config/database.js';
import { estimateTokens } from './tokens.js';

let cache = null;

export function getPersona() {
    if (cache) return cache;
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM persona WHERE id = 1').get();
    if (!row) throw new Error('persona 表没有默认角色，请先运行 npm run db:init');

    cache = {
        name: row.name,
        avatar: row.avatar ?? '',
        prompt: row.prompt,
        examples: parseExamples(row.examples),
        tailPrompt: row.tail_prompt ?? '',
    };

    // 人设占多少上下文预算，一眼可见：调语气时先看这个数
    console.log(
        `[persona] 已加载「${cache.name}」：人设 ${estimateTokens(cache.prompt)} token · ` +
            `${cache.examples.length} 条示例 · 末尾复述 ${estimateTokens(cache.tailPrompt)} token`,
    );
    return cache;
}

function parseExamples(raw) {
    if (!raw) return [];
    try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr.filter((p) => Array.isArray(p) && p.length === 2) : [];
    } catch {
        return []; // 脏数据不炸服务，当没有示例
    }
}

export function savePersona({ name, avatar, prompt, examples, tailPrompt }) {
    const db = getDatabase();
    db.prepare(
        `UPDATE persona SET name = ?, avatar = ?, prompt = ?, examples = ?, tail_prompt = ?, updated_at = ?
         WHERE id = 1`,
    ).run(
        name,
        avatar ?? '',
        prompt,
        JSON.stringify(Array.isArray(examples) ? examples : []),
        tailPrompt ?? '',
        Date.now(),
    );
    cache = null; // 下次读取重新加载
    return getPersona();
}

/**
 * 渲染成给模型的两段 system：
 *   head —— 人设 + 示例，放在最前
 *   tail —— 行为复述，放在历史之后（防稀释）
 */
export function personaMessages() {
    const p = getPersona();

    const parts = [p.prompt.trim()];
    if (p.examples.length) {
        parts.push('示例：');
        for (const [user, assistant] of p.examples) {
            parts.push(`用户：${user}\n你：${assistant}`);
        }
    }

    return {
        head: { role: 'system', content: parts.join('\n\n') },
        tail: p.tailPrompt.trim() ? { role: 'system', content: p.tailPrompt.trim() } : null,
    };
}
