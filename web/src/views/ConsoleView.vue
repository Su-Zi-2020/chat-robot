<template>
    <div class="console">
        <header>
            <div class="brand">
                <span class="dot"></span>
                <div>
                    <div class="title">控制台</div>
                    <div class="sub">不套角色卡 · 不读历史 · 不写库</div>
                </div>
            </div>
            <a class="link" href="#">← 返回对话</a>
        </header>

        <p class="note">
            左边这块是"原样输出"：只发你写的这一句给模型，前面不拼任何人设、示例、记忆。
            <b>直读原文</b> 连模型都不经过，直接送语音合成 —— 想测某句话读出什么效果，用这个最准。
        </p>

        <!-- 模型设置：存到后端 settings 表，整个站（控制台 + 对话页）都会用 -->
        <section class="settings">
            <label class="field">
                <span class="label">对话模型 <em>DeepSeek</em></span>
                <select v-model="model" class="model" @change="onSettingsChange">
                    <option v-for="m in models" :key="m.id" :value="m.id">{{ m.label }}</option>
                </select>
            </label>
            <label class="field">
                <span class="label">音频模型 <em>Fish Audio</em></span>
                <select v-model="ttsModel" class="model" @change="onSettingsChange">
                    <option v-for="m in ttsModels" :key="m.id" :value="m.id">{{ m.label }}</option>
                </select>
            </label>
            <span class="tip" v-if="savedTip">{{ savedTip }}</span>
            <p v-if="settingsError" class="error">{{ settingsError }}</p>
        </section>

        <section class="panel">
            <label class="field">
                <span class="label">要测的文本</span>
                <textarea
                    v-model="text"
                    rows="4"
                    placeholder="刷到了原帖，破崩了，然后我又在微博上刷到了原帖，我又破崩了。"
                    @keydown.meta.enter="doChat"
                    @keydown.ctrl.enter="doChat"
                ></textarea>
            </label>

            <label class="field">
                <span class="label">
                    附加 system <em>留空 = 只发 user 消息，最接近"原本输出"</em>
                </span>
                <input v-model="system" placeholder="例如：只回一句话，不要客套" />
            </label>

            <div class="controls">
                <button class="btn" :disabled="!text.trim() || busy" @click="doTts">
                    直读原文（TTS）
                </button>
                <button class="btn primary" :disabled="!text.trim() || busy" @click="doChat">
                    走一遍模型
                </button>
                <button v-if="busy" class="btn ghost" @click="abort">停止</button>
                <span class="tip">⌘/Ctrl + Enter 直接走模型</span>
            </div>

            <p v-if="error" class="error">{{ error }}</p>
        </section>

        <section v-if="results.length" class="results">
            <div class="results-head">
                <span>本次测试（仅内存，刷新即清空）</span>
                <button class="link" @click="clearResults">清空</button>
            </div>

            <article v-for="r in results" :key="r.id" class="item">
                <div class="item-head">
                    <span class="kind" :class="r.kind">{{ r.kind === 'tts' ? '直读' : '模型' }}</span>
                    <button class="speak" :title="speakTitle(r)" @click="togglePlay(r)">
                        <VoiceIcon :state="r.playState || 'idle'" :size="15" />
                    </button>
                    <span class="metrics">
                        <template v-if="r.kind === 'tts'">
                            <template v-if="r.ttsMs">{{ r.ttsMs }} ms 合成</template>
                            <template v-else>尚未合成</template>
                            · {{ r.chars }} 字
                        </template>
                        <template v-else>
                            {{ r.ms }} ms
                            <template v-if="r.firstMs">· 首字 {{ r.firstMs }} ms</template>
                            <template v-if="r.chars">· {{ r.chars }} 字</template>
                            <template v-if="r.ttsMs">· 合成 {{ r.ttsMs }} ms</template>
                            <template v-if="r.usage">· {{ r.usage.prompt_tokens }}→{{ r.usage.completion_tokens }} tok</template>
                            <template v-if="r.finish === 'length'">· ⚠️ 被 max_tokens 截断</template>
                        </template>
                    </span>
                </div>
                <p class="item-text">{{ r.text }}</p>
            </article>
        </section>
    </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { ApiError, consoleChat, fetchConfig, saveSettings, ttsBlob } from '../api';
import VoiceIcon from '../components/VoiceIcon.vue';

const text = ref('');
const system = ref('');
const model = ref('');
const models = ref([]);
const ttsModel = ref('');
const ttsModels = ref([]);
const savedTip = ref('');
const settingsError = ref('');
const busy = ref(false);
const error = ref('');
const results = ref([]); // 仅本次会话，不落库

let seq = 0; // 结果自增 id
let controller = null; // 正在跑的模型请求

// ---------- 播放 ----------
const player = new Audio();
player.preload = 'auto';
let playerUnlocked = false;
let unlockPromise = null;
let playingId = null;
let resolvePlay = null;
const SILENT_WAV =
    'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

function unlockPlayer() { // 必须借点击手势解锁，之后 play() 才不被拦
    if (playerUnlocked) return Promise.resolve();
    if (unlockPromise) return unlockPromise;
    player.src = SILENT_WAV;
    unlockPromise = player.play()
        .then(() => {
            player.pause();
            playerUnlocked = true;
        })
        .catch(() => {})
        .finally(() => {
            unlockPromise = null;
        });
    return unlockPromise;
}

function stopPlay() {
    if (playingId !== null) {
        const r = results.value.find((x) => x.id === playingId);
        if (r) r.playState = '';
    }
    playingId = null;
    player.pause();
    resolvePlay?.();
    resolvePlay = null;
}

/** 按标点切成不超过 300 字的段（/api/tts 单次上限 500 字） */
function splitForTts(t) {
    const chunks = [];
    let buf = '';
    for (const piece of t.split(/(?<=[。！？!?…\n])/)) {
        if ([...buf].length + [...piece].length > 300 && buf) {
            chunks.push(buf);
            buf = '';
        }
        buf += piece;
    }
    if (buf.trim()) chunks.push(buf);
    return chunks.map((c) => c.trim()).filter((c) => [...c].length >= 2);
}

/** 并发受限的 map：同时最多 limit 个（Fish 并发配额 5，留余量） */
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i]);
        }
    });
    await Promise.all(workers);
    return out;
}

function speakTitle(r) {
    if (r.playState === 'loading') return '正在合成…';
    if (r.playState === 'playing') return '停止';
    if (r.playState === 'error') return r.playError || '语音不可用，点一下重试';
    return '播放这段';
}

/** 点喇叭：这条在播就停，否则从这条开始播 */
async function togglePlay(r) {
    if (playingId === r.id) return stopPlay();

    stopPlay();
    playingId = r.id;
    await unlockPlayer();
    if (playingId !== r.id) return; // 等解锁期间又点了别的

    try {
        if (!r.blobs) {
            r.playState = 'loading';
            const chunks = splitForTts(r.text);
            if (!chunks.length) throw new Error('没有可朗读的内容');
            const t0 = performance.now();
            // 并发 3：总等待 ≈ 最慢的一批，不是所有段累加
            r.blobs = (await mapLimit(chunks, 3, (c) => ttsBlob(c, ttsModel.value))).filter(Boolean);
            r.ttsMs = Math.round(performance.now() - t0);
        }
        if (playingId !== r.id) return;

        r.playState = 'playing';
        for (const blob of r.blobs) {
            if (playingId !== r.id) break; // 期间被停掉 / 换了别的

            const url = URL.createObjectURL(blob);
            await new Promise((resolve) => {
                resolvePlay = resolve;
                player.onended = player.onerror = () => resolve();
                player.src = url;
                player.play().catch((e) => {
                    console.warn('[console] 播放被拒绝:', e.name, e.message);
                    resolve();
                });
            });
            resolvePlay = null;
            URL.revokeObjectURL(url);
        }
    } catch (e) {
        r.playState = 'error';
        r.playError = e.message;
        error.value = `语音合成失败：${e.message}`;
    } finally {
        if (playingId === r.id) {
            if (r.playState !== 'error') r.playState = '';
            playingId = null;
        }
    }
}

// ---------- 两种测试 ----------
function push(result) {
    const r = { id: ++seq, ...result };
    results.value.unshift(r);
    return r;
}

/** 直读：只走 TTS，不经模型 —— 测"这句话读出来是什么样" */
function doTts() {
    const t = text.value.trim();
    if (!t || busy.value) return;

    error.value = '';
    const r = push({ kind: 'tts', text: t, chars: [...t].length });
    togglePlay(r); // 不 await：合成+播放期间界面上还能操作（再点就停）
}

/** 走模型：只发 user（可选择加一句 system），不拼人设 */
async function doChat() {
    const t = text.value.trim();
    if (!t || busy.value) return;

    error.value = '';
    busy.value = true;
    controller = new AbortController();

    const t0 = performance.now();
    let firstMs = null;
    let acc = '';

    try {
        const res = await consoleChat({
            text: t,
            system: system.value.trim(),
            model: model.value || undefined,
            signal: controller.signal,
            onDelta: (d) => {
                if (firstMs === null) firstMs = Math.round(performance.now() - t0);
                acc += d;
            },
        });

        push({
            kind: 'chat',
            text: res.text || '(空回复)',
            ms: Math.round(performance.now() - t0),
            firstMs,
            chars: res.chars,
            usage: res.usage,
            finish: res.finish,
        });

        if (!res.text.trim()) error.value = '模型返回了空正文（可能是 max_tokens 被思考用光了）';
    } catch (e) {
        if (e.name === 'AbortError') {
            if (acc) push({ kind: 'chat', text: acc, ms: Math.round(performance.now() - t0), firstMs, chars: acc.length });
        } else if (e instanceof ApiError) {
            error.value = e.code === 1005 ? '请先登录（登录后才能测）' : e.message;
        } else {
            error.value = e.message;
        }
    } finally {
        busy.value = false;
        controller = null;
    }
}

function abort() {
    controller?.abort();
}

function clearResults() {
    stopPlay();
    results.value = [];
}

onMounted(async () => {
    player.volume = 1;
    const cfg = await fetchConfig();
    models.value = cfg.models ?? [];
    model.value = cfg.chatModel ?? cfg.model ?? '';
    ttsModels.value = cfg.ttsModels ?? [];
    ttsModel.value = cfg.ttsModel ?? '';
});

// 切换模型 → 存到后端（全站生效）
async function onSettingsChange() {
    savedTip.value = '';
    settingsError.value = '';
    try {
        await saveSettings({ chatModel: model.value, ttsModel: ttsModel.value });
        savedTip.value = '已保存';
        setTimeout(() => { if (savedTip.value === '已保存') savedTip.value = ''; }, 1500);
    } catch (e) {
        settingsError.value = e.message;
    }
}
</script>

<style scoped>
.console {
    max-width: 780px;
    margin: 0 auto;
    padding: 28px 20px 64px;
    display: flex;
    flex-direction: column;
    gap: 16px;
}

header {
    display: flex;
    align-items: center;
    justify-content: space-between;
}
.brand { display: flex; align-items: center; gap: 10px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #5fbf8f; }
.title { font-size: 16px; font-weight: 600; color: #2f5d4a; }
.sub { font-size: 12px; color: #8ba39a; }

.note {
    margin: 0;
    font-size: 12.5px;
    line-height: 1.7;
    color: #6c837a;
    background: #f4fbf6;
    border: 1px solid #dcefe3;
    border-radius: 12px;
    padding: 10px 13px;
}
.note b { color: #2f5d4a; }

.settings {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 14px;
    padding: 12px 14px;
    border: 1px solid #e3eee8;
    border-radius: 12px;
    background: #fbfefc;
}
.settings .field { min-width: 220px; flex: 1; }
.settings .tip { color: #5fbf8f; font-size: 12px; align-self: center; }

.panel {
    display: flex;
    flex-direction: column;
    gap: 12px;
    background: #fff;
    border: 1px solid #e2f0e8;
    border-radius: 16px;
    padding: 16px;
}

.field { display: flex; flex-direction: column; gap: 6px; }
.label { font-size: 12px; color: #6c837a; }
.label em { font-style: normal; color: #9db5ab; }

textarea, input {
    width: 100%;
    border: 1px solid #d9ebe1;
    border-radius: 10px;
    padding: 9px 11px;
    font: inherit;
    font-size: 13.5px;
    color: #3a4a42;
    background: #fbfefc;
    resize: vertical;
}
textarea:focus, input:focus { outline: none; border-color: #9fd7b9; }

.controls { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }

.btn {
    border: 1px solid #d9ebe1;
    background: #fff;
    color: #2f5d4a;
    border-radius: 10px;
    padding: 7px 14px;
    font-size: 13px;
    cursor: pointer;
}
.btn:hover:not(:disabled) { border-color: #9fd7b9; background: #f4fbf6; }
.btn.primary { background: #4fae7d; border-color: #4fae7d; color: #fff; }
.btn.primary:hover:not(:disabled) { background: #45996c; }
.btn.ghost { color: #b9564f; border-color: #f0d9d7; }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }

.model {
    border: 1px solid #d9ebe1;
    border-radius: 9px;
    padding: 6px 8px;
    font-size: 12px;
    color: #3a4a42;
    background: #fff;
}
.tip { font-size: 11px; color: #a9bdb4; }

.error { margin: 0; font-size: 12.5px; color: #c0574f; }

.results { display: flex; flex-direction: column; gap: 10px; }
.results-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12px;
    color: #8ba39a;
}

.item {
    background: #fff;
    border: 1px solid #e2f0e8;
    border-radius: 14px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 7px;
}
.item-head { display: flex; align-items: center; gap: 8px; }

.kind {
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 999px;
    background: #eef7f1;
    color: #4a8f70;
}
.kind.tts { background: #f2eefb; color: #7a63b8; }

.speak {
    display: inline-flex;
    align-items: center;
    border: 0;
    background: none;
    padding: 1px 2px;
    line-height: 1;
    color: #6c837a;
    cursor: pointer;
    opacity: 0.75;
    transition: opacity 0.15s, color 0.15s;
}
.speak:hover { opacity: 1; color: #4fae7d; }

.metrics { font-size: 11px; color: #a9bdb4; margin-left: auto; text-align: right; }

.item-text {
    margin: 0;
    font-size: 14px;
    line-height: 1.75;
    white-space: pre-wrap;
    color: #3a4a42;
}

.link {
    font-size: 12px;
    color: #6c837a;
    text-decoration: none;
    border: 0;
    background: none;
    cursor: pointer;
    padding: 0;
    border-bottom: 1px solid transparent;
}
.link:hover { color: #2f5d4a; border-bottom-color: #cfe7d8; }
</style>
