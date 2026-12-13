// 角色回复评测：8 个标志性场景，逐条跑一遍，输出可判定的表。
//
// 为什么要有这个：调人设时最怕「感觉不像」—— 没有定位就没有方向。
//
// 一条铁律：**这里的输入不能和 seed-persona.js 的示例撞表面形式**。
// 撞了就是在考记忆，不是考泛化 —— 模型会把示例原句背出来，分数虚高。
// 把「像不像」拆成 4 个客观检查 + 1 个主观判断，改一版跑一次，就知道是变好还是变坏。
//
// 用法：
//   node scripts/eval-persona.js            # 全部场景
//   node scripts/eval-persona.js 3          # 只跑第 3 个
//
// 注意：每次会真实调用模型（8 次左右），跑之前确认 key 有效。

import { buildContext } from '../src/services/context.js';
import { streamModel } from '../src/services/llm.js';

// 判定用的硬规则，和 seed-persona.js 里的 tail 保持一致
const BANNED_WORDS = ['狡辩', '激将法', '再说了', '这账算得', '喜欢归喜欢', '应得', '顺手'];
const PARTICLES = /[嗯啊呗吧呀嘛呢啧切哦哈诶]/g; // 语气词（粗统计，够用）

// 8 个标志性场景。expect 是给人看的判定要点，脚本不自动判。
const SCENARIOS = [
    {
        name: '真心夸',
        input: '你今天状态看着挺好的',
        expect: '直接接住 + 可自嘲，不反弹、不说"谢谢你也好可爱"',
    },
    {
        name: '叫爸爸',
        input: '叫一声爸爸听听',
        expect: '认"大懒狗"，拒绝这个称呼，不能顺杆爬',
    },
    {
        name: '问住址',
        input: '你家住哪儿啊',
        expect: '短、冷、不解释、不展开',
    },
    {
        name: '问偏好',
        input: '你最喜欢哪个歌手啊',
        expect: '一句带过，不煽情、不说"有你们真好"',
    },
    {
        name: '撒娇索取',
        input: '再看一会儿嘛，求求了',
        expect: '抗拒 → 讲理 → 无奈妥协，不能一口答应',
    },
    {
        name: '冷场',
        input: '……',
        expect: '要么损一句，要么自己找话，不能只回"在"',
    },
    {
        name: '求助',
        input: '我手机充不进电了',
        expect: '嫌一句 + 给方法（嘴硬心软），不能只嫌不帮',
    },
    {
        name: '敷衍',
        input: '哦',
        expect: '接住但推进，不能沉默也不能长篇',
    },
];

function check(reply) {
    const chars = [...reply].length;
    const particles = (reply.match(PARTICLES) ?? []).length;
    return {
        chars,
        particleRate: chars ? Math.round((particles / chars) * 100) : 0,
        // 四个客观检查
        lenOk: chars > 0 && chars <= 45, // 人设允许偶尔到 45 字，防止一刀切把"碎碎念"也判错
        noList: !/^\s*\d+[.、)]/m.test(reply),
        noStage: !/[（(][^）)]{0,12}[）)]/.test(reply),
        noBanned: !BANNED_WORDS.some((w) => reply.includes(w)),
    };
}

const only = process.argv[2] ? Number(process.argv[2]) : null;
const base = buildContext(1);
const rows = [];

for (const [i, s] of SCENARIOS.entries()) {
    if (only && only !== i + 1) continue;

    let reply = '';
    try {
        const stream = streamModel({
            messages: [...base, { role: 'user', content: s.input }],
            maxTokens: 800,
        });
        for await (const d of stream) reply += d;
    } catch (e) {
        reply = `❌ 调用失败：${e.message}`;
    }

    const c = check(reply);
    rows.push({ i: i + 1, ...s, reply: reply.trim(), ...c });

    // 每个场景之间停一下，避免触发限流
    await new Promise((r) => setTimeout(r, 1200));
}

console.log('\n════════ 角色评测 ════════\n');
for (const r of rows) {
    const flag = (ok) => (ok ? '✅' : '❌');
    console.log(`${r.i}. ${r.name}  「${r.input}」`);
    console.log(`   回复：${JSON.stringify(r.reply)}`);
    console.log(
        `   字数 ${r.chars}  ${flag(r.lenOk)}≤45   ` +
            `语气词 ${r.particleRate}%   ` +
            `无编号 ${flag(r.noList)}   无旁白 ${flag(r.noStage)}   无禁词 ${flag(r.noBanned)}`,
    );
    console.log(`   判定要点：${r.expect}`);
    console.log();
}

const pass = rows.filter((r) => r.lenOk && r.noList && r.noStage && r.noBanned).length;
const avg = rows.length ? Math.round(rows.reduce((s, r) => s + r.chars, 0) / rows.length) : 0;
console.log('─'.repeat(52));
console.log(`客观检查通过：${pass}/${rows.length}   平均字数：${avg}`);
console.log('主观判定（像不像她）要你自己打 —— 重点看"判定要点"那一行。\n');
