// 角色的「当前状态」——把静态人设变成一个有生活节奏的人。
//
// 为什么不做成随机：真人状态是连续且有因果的。凌晨四点她不该精神饱满，
// 下午站了半天花店她该累。所以全部由真实时钟推导，同一时刻任何用户看到的状态一致。
//
// 为什么不落库（暂时）：
//   时间 / 时段 / 活动 / 体力 是时钟的函数，存了反而要处理"多久更新一次"。
//   心情如果要做成会被对话影响的（被骂了下滑、被夸了回升），那时才需要一张
//   persona_state 表 + 回归基线逻辑 —— 见文件末尾 TODO。

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// 一天的时间表。from/to 是小时，支持跨午夜（22 → 2）。
// tone 是「这个时段该怎么说话」，没有它就只是个状态展示，影响不了输出。
const SLOTS = [
    {
        from: 2, to: 6, period: '凌晨',
        activity: '本该睡了，还在床上刷手机',
        energy: '困得不行',
        tone: '困到懒得组织句子，回得很短，能敷衍就敷衍，别展开',
    },
    {
        from: 6, to: 9, period: '清晨',
        activity: '还没起 / 刚被闹钟拖起来',
        energy: '迷糊',
        tone: '刚醒，反应慢半拍，说话更短更含糊，被问多了会烦',
    },
    {
        from: 9, to: 12, period: '上午',
        activity: '在花店，浇花、剪枝、搬花',
        energy: '还行',
        tone: '在干活，回得随意，偶尔抱怨两句手酸腰疼',
    },
    {
        from: 12, to: 14, period: '中午',
        activity: '吃饭 / 摸鱼',
        energy: '还行',
        tone: '一天里比较放松的时段，可以聊吃的、聊闲事',
    },
    {
        from: 14, to: 18, period: '下午',
        activity: '还在花店，已经站了半天',
        energy: '开始累了',
        tone: '有点烦，耐心变薄，别主动开长话题',
    },
    {
        from: 18, to: 22, period: '傍晚',
        activity: '回家了，可能开播',
        energy: '缓过来了',
        tone: '一天里精神最好的一段，愿意多聊两句，也最容易损人',
    },
    {
        from: 22, to: 2, period: '深夜',
        activity: '熬夜刷手机，不想睡',
        energy: '累了但还撑着',
        tone: '懒散、话少，容易敷衍和转移话题',
    },
];

const WEEKEND_NOTE = { from: 9, to: 18, activity: '花店今天最忙，一直在包花' };

function slotFor(hour) {
    for (const s of SLOTS) {
        const inRange = s.from < s.to
            ? hour >= s.from && hour < s.to
            : hour >= s.from || hour < s.to; // 跨午夜
        if (inRange) return s;
    }
    return SLOTS[0];
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * 当前状态。纯函数，传 now 便于测试。
 * @returns {{weekday:string, clock:string, period:string, activity:string, energy:string, tone:string}}
 */
export function currentState(now = new Date()) {
    const slot = slotFor(now.getHours());
    const weekday = WEEKDAYS[now.getDay()];
    const isWeekend = now.getDay() === 0 || now.getDay() === 6;

    // 周末花店更忙，覆盖白天的活动描述
    const activity =
        isWeekend && now.getHours() >= WEEKEND_NOTE.from && now.getHours() < WEEKEND_NOTE.to
            ? WEEKEND_NOTE.activity
            : slot.activity;

    return {
        weekday,
        clock: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
        period: slot.period,
        activity,
        energy: slot.energy,
        tone: slot.tone,
    };
}

/** 渲染成注入上下文的那一段 */
export function renderState(now = new Date()) {
    const s = currentState(now);
    return (
        `当前状态：${s.weekday} ${s.clock}（${s.period}）· ${s.activity} · ${s.energy}\n` +
        `此刻的说话方式：${s.tone}`
    );
}

// TODO（需要一张 persona_state 表才能做）：
//   - 心情做成持久值 -2..+2，被骂/被夸时调整，每几小时向 0 回归
//   - 熬夜次数累计成「体力透支」，连续几天的状态会变差（健康）
//   - 地点从「推导」变成「可被事件改写」（比如她说"我出门了"）
// 做这些之前，先把「当前状态」接进装配并验证它真的影响输出。
