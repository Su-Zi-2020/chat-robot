// 运行时设置：存 settings 表（key/value）。
//
// 为什么要这个：模型（DeepSeek flash/pro、TTS s3-pro-free/s3-pro）要在控制台里切，
// 而 config 是启动时读一次的常量。这里存到库里，重启也还在。
//
// 目前只有两个 key：
//   chat_model  DeepSeek 模型 id（deepseek-flash / deepseek-v4-pro）
//   tts_model   TTS 引擎模型（s3-pro-free / s3-pro）

import { getDatabase } from './index.js';

function ensureTable() {
    const db = getDatabase();
    db.exec(`
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    `);
    return db;
}

export function getSetting(key, fallback = null) {
    const db = ensureTable();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
}

export function setSetting(key, value) {
    const db = ensureTable();
    db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, String(value));
}

export function getSettings() {
    const db = ensureTable();
    const rows = db.prepare('SELECT key, value FROM settings').all();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
