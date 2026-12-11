<template>
    <div class="app">
        <div class="shop">
            <header>
                <div class="brand">
                    <div class="avatar">
                        <img v-if="avatarUrl" :src="avatarUrl" alt="" @error="avatarUrl = ''" />
                        <template v-else>{{ persona.avatar || '🌿' }}</template>
                    </div>
                    <div>
                        <div class="title">{{ persona.name || '明前奶绿' }}</div>
                        <div class="sub">LAPLACE 花店 · 店员 <span class="tag">营业中</span></div>
                    </div>
                </div>
                <div class="actions">
                    <template v-if="user">
                        <select v-if="models.length > 1" v-model="model" class="model" :disabled="streaming" title="用哪个模型回这一轮">
                            <option v-for="m in models" :key="m.id" :value="m.id">{{ m.label }}</option>
                        </select>
                        <span class="who">{{ user.login }}</span>
                        <button class="link danger" :disabled="streaming" @click="doClear">清空</button>
                        <button class="link" @click="doLogout">退出</button>
                    </template>
                    <a v-else class="link" href="/api/auth/github">登录</a>
                </div>
            </header>

            <div class="mood">
                <span class="dot"></span>
                <span>花店今日晴 · 百合开了一支 · 今日 19 岁 ฅ</span>
            </div>

            <!-- 未登录 -->
            <main v-if="!user" class="login">
                <p class="title-lg">进门先敲个门</p>
                <p class="tip">用 GitHub 登录，历史会存在你名下，换设备也能接着聊。</p>
                <a class="primary" href="/api/auth/github">用 GitHub 登录</a>
            </main>

            <!-- 消息 -->
            <main v-else ref="listEl">
                <div class="day">今天</div>
                <p v-if="!messages.length" class="empty">藤椅还空着，说点什么吧。</p>

                <div v-for="(m, i) in messages" :key="i" class="row" :class="m.role">
                    <div v-if="m.role === 'assistant'" class="meta">{{ persona.name || '奶绿' }}</div>
                    <div class="bubble">{{ m.content }}</div>
                </div>
            </main>

            <form v-if="user" @submit.prevent="send">
                <div class="field">
                    <input
                        ref="inputEl"
                        v-model="input"
                        placeholder="和奶绿说点什么…"
                        autocomplete="off"
                        :maxlength="maxInputChars"
                    />
                </div>
                <button class="send" :disabled="streaming || !input.trim()">送出</button>
            </form>
            <div class="hint">LAPLACE · 阳光好的时候就开门</div>
        </div>
    </div>
</template>

<script setup>
import { nextTick, onMounted, ref } from 'vue';
import { ApiError, clearMessages, fetchConfig, fetchMessages, fetchMe, fetchPersona, logout, streamChat } from '../api';

const messages = ref([]); // 消息列表：{ role, content }
const input = ref(''); // 输入框内容
const streaming = ref(false); // 是否正在接收流式回复
const listEl = ref(null); // 消息列表 DOM，用于滚动
const inputEl = ref(null); // 输入框 DOM，用于聚焦
const user = ref(null); // 当前登录用户，null = 未登录
const maxInputChars = ref(2000); // 单条输入上限，从后端配置读
const models = ref([]); // 可选模型 [{ key, id, label }]，来自 /api/config
const model = ref(''); // 本轮用的模型 id；空 = 用后端默认
const persona = ref({ name: '', avatar: '' }); // 角色名与头像
const avatarUrl = ref(''); // 头像图片地址（空则用 emoji 兜底）

function scrollToBottom() { // 滚到底部
    const el = listEl.value;
    if (el) el.scrollTop = el.scrollHeight;
}

async function loadHistory() {
    try {
        messages.value = await fetchMessages();
    } catch {
        // 后端没起来时静默失败；发消息时会显示具体错误
    }
}

async function doClear() { // 清空本地 + 服务端历史，不可恢复
    if (streaming.value) return;
    if (!confirm('清空全部聊天记录？数据库里的也会删除，无法恢复。')) return;
    try {
        await clearMessages();
        messages.value = [];
    } catch (e) {
        alert(e instanceof ApiError ? e.message : '清空失败，请稍后重试');
    }
}

async function send() {
    const text = input.value.trim();
    if (!text || streaming.value) return;

    messages.value.push({ role: 'user', content: text });
    input.value = '';
    streaming.value = true;

    messages.value.push({ role: 'assistant', content: '' });
    const index = messages.value.length - 1;

    await nextTick();
    scrollToBottom();

    try {
        await streamChat({
            text,
            model: model.value || undefined, // 空则用后端默认
            onDelta: (delta) => {
                messages.value[index].content += delta;
                scrollToBottom();
            },
        });
    } catch (e) {
        if (e instanceof ApiError && e.code === 1005) {
            user.value = null;
            return;
        }
        messages.value[index].content = `出错：${e.message}`;
    } finally {
        streaming.value = false;
        await nextTick();
        scrollToBottom();
        inputEl.value?.focus();
    }
}

async function doLogout() {
    await logout();
    user.value = null;
    messages.value = [];
}

onMounted(async () => {
    const [cfg, p] = await Promise.all([fetchConfig(), fetchPersona().catch(() => null)]);
    maxInputChars.value = cfg.maxInputChars ?? 2000;
    models.value = cfg.models ?? [];
    model.value = cfg.model ?? ''; // 默认选中后端当前模型
    if (p) {
        persona.value = p;
        // persona.avatar 是图片地址时用它，否则保持 emoji
        if (/^(https?:\/\/|\/)/.test(p.avatar ?? '')) avatarUrl.value = p.avatar;
        // 标签页标题跟着角色名走 —— 改 persona 表不用改前端代码
        if (p.name) document.title = p.name;
    }

    try {
        user.value = await fetchMe();
    } catch {
        user.value = null;
    }
    if (user.value) await loadHistory();
    await nextTick();
    scrollToBottom();
    inputEl.value?.focus();
});
</script>

<style scoped>
.app {
    min-height: 100vh;
    display: grid;
    align-items: center;
    justify-items: center;
    padding: 28px 16px;
    position: relative;
    background-image:
        linear-gradient(180deg, rgba(246, 252, 246, 0.62), rgba(230, 244, 234, 0.72)),
        url('/bg-greenhouse.jpg');
    background-size: cover;
    background-position: 72% center;
    font-family: -apple-system, 'PingFang SC', 'Hiragino Sans GB', sans-serif;
    color: #34443b;
}

/* 底部渐隐：既柔化画面，也盖住图片右下角的水印 */
.app::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 90px;
    background: linear-gradient(transparent, rgba(238, 248, 240, 0.55));
    pointer-events: none;
}

.shop {
    position: relative;
    z-index: 1;
    width: min(720px, 100%);
    height: min(760px, calc(100vh - 56px));
    display: flex;
    flex-direction: column;
    border-radius: 30px;
    background: rgba(255, 255, 255, 0.62);
    backdrop-filter: blur(22px) saturate(1.15);
    -webkit-backdrop-filter: blur(22px) saturate(1.15);
    border: 1px solid rgba(255, 255, 255, 0.85);
    box-shadow: 0 24px 60px rgba(47, 93, 74, 0.18), 0 2px 0 rgba(255, 255, 255, 0.9) inset;
    overflow: hidden;
}

header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 18px 22px 14px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.7);
}

.brand { display: flex; align-items: center; gap: 13px; }

.avatar {
    position: relative;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 19px;
    background: radial-gradient(circle at 34% 30%, #ffffff 0%, #d9ecd9 42%, #a8d5ba 100%);
    border: 1px solid #fff;
    box-shadow: 0 4px 14px rgba(47, 93, 74, 0.2);
}

.avatar img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: 50%;
}

.title {
    font-family: 'Songti SC', 'STSong', 'SimSun', serif;
    font-size: 19px;
    letter-spacing: 0.08em;
    line-height: 1.15;
}

.sub {
    margin-top: 3px;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    letter-spacing: 0.14em;
    color: #6c837a;
}

.tag {
    padding: 1px 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.8);
    border: 1px solid #cfe7d8;
    font-size: 10px;
    color: #2f5d4a;
}

.actions { display: flex; align-items: center; gap: 14px; }
.who { font-size: 12px; color: #6c837a; }

/* 模型切换：默认隐藏（只有 /api/config 返回多个模型时才出现） */
.model {
    border: 1px solid #d6e6db;
    border-radius: 6px;
    background: #fff;
    color: #6c837a;
    font-size: 12px;
    padding: 2px 4px;
    cursor: pointer;
    outline: none;
}
.model:hover { border-color: #cfe7d8; color: #2f5d4a; }
.model:disabled { opacity: 0.5; cursor: not-allowed; }

.link {
    border: 0;
    background: none;
    padding: 0;
    font-size: 12px;
    color: #6c837a;
    cursor: pointer;
    border-bottom: 1px solid transparent;
    text-decoration: none;
}
.link:hover { border-bottom-color: #cfe7d8; color: #2f5d4a; }
.link.danger:hover { color: #c0574f; border-bottom-color: #e7c3c0; }
.link:disabled { opacity: 0.4; cursor: not-allowed; }

.mood {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 22px;
    font-size: 12px;
    color: #6c837a;
    background: rgba(255, 255, 255, 0.42);
    border-bottom: 1px solid rgba(255, 255, 255, 0.6);
}

.dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #7fbc9a;
    box-shadow: 0 0 0 3px rgba(168, 213, 186, 0.45);
}

main {
    flex: 1;
    overflow-y: auto;
    padding: 20px 22px 10px;
    display: flex;
    flex-direction: column;
    gap: 16px;
}
main::-webkit-scrollbar { width: 8px; }
main::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.75); border-radius: 8px; }

.day {
    align-self: center;
    font-size: 11px;
    color: #9db5ab;
    letter-spacing: 0.22em;
    padding: 0 12px 2px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.85);
}

.empty { text-align: center; color: #9db5ab; font-size: 13px; padding: 28px 0; }

.row { display: flex; flex-direction: column; gap: 5px; max-width: 78%; }
.row.user { align-self: flex-end; align-items: flex-end; }
.row.assistant { align-self: flex-start; align-items: flex-start; }

.meta { font-size: 11px; color: #8ba39a; letter-spacing: 0.06em; padding: 0 4px; }

.bubble {
    padding: 12px 15px;
    font-size: 14px;
    line-height: 1.78;
    white-space: pre-wrap;
    border-radius: 18px;
    word-break: break-word;
}

.user .bubble {
    background: linear-gradient(160deg, rgba(201, 232, 211, 0.88), rgba(168, 213, 186, 0.82));
    color: #244035;
    border-bottom-right-radius: 5px;
    border-top-left-radius: 12px;
    box-shadow: 0 4px 14px rgba(79, 138, 104, 0.18);
}

.assistant .bubble {
    background: rgba(255, 255, 255, 0.72);
    border: 1px solid rgba(255, 255, 255, 0.85);
    color: #2c433a;
    border-bottom-left-radius: 5px;
    border-top-right-radius: 12px;
    box-shadow: 0 4px 16px rgba(47, 93, 74, 0.08);
}

form {
    display: flex;
    gap: 10px;
    padding: 14px 18px 12px;
    border-top: 1px solid rgba(255, 255, 255, 0.7);
    background: rgba(255, 255, 255, 0.38);
}

.field {
    flex: 1;
    display: flex;
    align-items: center;
    background: rgba(255, 255, 255, 0.9);
    border: 1px solid rgba(255, 255, 255, 0.95);
    border-radius: 999px;
    padding: 0 18px;
    transition: box-shadow 0.18s, border-color 0.18s;
}
.field:focus-within { border-color: #a8d5ba; box-shadow: 0 0 0 4px rgba(168, 213, 186, 0.35); }

input {
    flex: 1;
    border: 0;
    outline: 0;
    background: transparent;
    padding: 13px 0;
    font-size: 14px;
    color: #34443b;
}
input::placeholder { color: #a9bdb4; }

.send {
    border: 0;
    border-radius: 999px;
    padding: 0 24px;
    font-size: 14px;
    color: #f7fffa;
    background: linear-gradient(160deg, #8fca9f, #4f8a68);
    box-shadow: 0 6px 16px rgba(79, 138, 104, 0.3);
    cursor: pointer;
}
.send:hover { filter: brightness(1.06); }
.send:disabled { opacity: 0.45; cursor: not-allowed; filter: none; }

.hint {
    text-align: center;
    font-size: 11px;
    color: #9db5ab;
    letter-spacing: 0.16em;
    padding: 0 0 12px;
}

.login {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    text-align: center;
    padding: 24px;
}

.title-lg {
    font-family: 'Songti SC', 'STSong', serif;
    font-size: 22px;
    letter-spacing: 0.1em;
    margin: 0;
}

.tip { margin: 0; font-size: 13px; color: #6c837a; max-width: 320px; line-height: 1.7; }

.primary {
    margin-top: 6px;
    padding: 11px 26px;
    border-radius: 999px;
    color: #f7fffa;
    text-decoration: none;
    font-size: 14px;
    background: linear-gradient(160deg, #8fca9f, #4f8a68);
    box-shadow: 0 6px 18px rgba(79, 138, 104, 0.3);
}
</style>

@media (max-width: 900px) {
    .app {
        justify-items: center;
        padding: 0;
        background-position: 70% 35%;
    }

    .shop {
        width: 100%;
        height: 100vh;
        border-radius: 0;
        border: 0;
    }
}
