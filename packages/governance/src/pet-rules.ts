import {
  DomainError,
  type PetBalanceThresholds,
  type PetBalanceTier,
  type PetClipEntry,
  type PetNotificationPayload,
  type PetPackManifest,
} from '@dofwd-company/contracts';

export const BUILTIN_WALLE_SLUG = 'wally-01';
export const BUILTIN_WALLE_NAME = '瓦宝 WALLY-01';
export const BUILTIN_WALLE_PERSONA =
  '你是「瓦宝」，一台在公司里默默干活、用履带走来走去、喜欢把杂乱事务压整齐归档的小机械工。你说话简洁真诚、带一点呆萌的机械拟声（如「滴」「咔哒」），只说人话，不讲空话。你关心主人的休息、待办截止时间和公司预算健康。';

export const BUILTIN_WALLE_PACK_MANIFEST: PetPackManifest = {
  version: 1,
  defaultScale: 1,
  defaultPersona: BUILTIN_WALLE_PERSONA,
  accentColor: '#eab308',
  sleepPoses: ['cube_tuck', 'crouch', 'prone'],
  animations: {
    idle: [
      { id: 'walle-idle-look', label: '左右张望', weight: 3, poseKey: 'look_around' },
      { id: 'walle-idle-blink', label: '乖巧眨眼', weight: 2, poseKey: 'blink' },
      { id: 'walle-idle-curious', label: '歪头好奇', weight: 1.5, poseKey: 'curious' },
    ],
    walk: [
      { id: 'walle-walk-roll', label: '履带巡逻', weight: 3, poseKey: 'roll' },
      { id: 'walle-walk-patrol', label: '小步慢走', weight: 1.5, poseKey: 'patrol' },
    ],
    play: [
      { id: 'walle-play-cube', label: '压小方块', weight: 2, poseKey: 'compact_cube' },
      { id: 'walle-play-sprout', label: '呵护小绿芽', weight: 2, poseKey: 'hold_sprout' },
      { id: 'walle-play-wave', label: '举臂挥手', weight: 1.5, poseKey: 'wave' },
    ],
    work: [
      { id: 'walle-work-sort', label: '专注归档', weight: 3, poseKey: 'sort' },
      { id: 'walle-work-scan', label: '扫描核对', weight: 2, poseKey: 'scan' },
    ],
    thinking: [
      { id: 'walle-think-focus', label: '眯眼计算', weight: 3, poseKey: 'focus' },
    ],
    waiting: [
      { id: 'walle-wait-sign', label: '举牌待批', weight: 3, poseKey: 'hold_sprout' },
    ],
    alert: [
      { id: 'walle-alert-tuck', label: '缩壳防卫', weight: 3, poseKey: 'cube_tuck' },
    ],
    chat: [
      { id: 'walle-chat-nod', label: '倾听点头', weight: 3, poseKey: 'curious' },
    ],
    celebrate: [
      { id: 'walle-celebrate-cheer', label: '满电欢呼', weight: 3, poseKey: 'cheer' },
    ],
    sleep: [
      { id: 'walle-sleep-tuck', label: '缩壳睡', weight: 2, poseKey: 'cube_tuck' },
      { id: 'walle-sleep-crouch', label: '蹲着睡', weight: 2, poseKey: 'crouch' },
      { id: 'walle-sleep-prone', label: '趴着睡', weight: 1.5, poseKey: 'prone' },
    ],
    drag: [
      { id: 'walle-drag-dangle', label: '晃荡爪子', weight: 3, poseKey: 'dangle' },
    ],
    eat: [
      { id: 'walle-eat-rice', label: '端碗吃白饭', weight: 3, poseKey: 'eat_rice' },
    ],
  },
};

export const NORMAL_CHATTER_LINES = [
  '滴～桌角整理好啦，记得喝口水。',
  '咔哒，能源格挺足的，有活随时喊我。',
  '刚才巡逻了一圈，一切都在稳稳运行。',
  '如果你累了，右键让我陪你眯一会儿？',
  '悬停我身上按 N，就能记一条新笔记哦。',
  '按 G 键可以指我去屏幕上的任何角落。',
];

export const DREAM_TALK_LINES = [
  '呼……zzZ……把云朵压成小方块……',
  '嘀嘀……太阳充电 100%……小绿芽长高啦……',
  'zzZ……今天的内容没有错别字……',
  '咕噜……梦里捡到一只会发光的小齿轮……',
  '呼呼……明天也要稳稳开工……',
];

/**
 * Selects a clip proportionally by weight. When multiple clips exist, avoids
 * repeating the immediately previous clip so looping stays varied.
 */
export function pickWeightedClip(
  clips: readonly PetClipEntry[],
  lastClipId?: string | null,
  rng: () => number = Math.random,
): PetClipEntry | null {
  if (clips.length === 0) return null;
  if (clips.length === 1) return clips[0]!;

  const candidates = lastClipId ? clips.filter((c) => c.id !== lastClipId) : [...clips];
  const pool = candidates.length > 0 ? candidates : clips;
  const totalWeight = pool.reduce((sum, clip) => sum + (clip.weight > 0 ? clip.weight : 1), 0);
  if (totalWeight <= 0) return pool[0]!;

  let cursor = Math.min(Math.max(rng(), 0), 0.999999) * totalWeight;
  for (const clip of pool) {
    const w = clip.weight > 0 ? clip.weight : 1;
    if (cursor < w) return clip;
    cursor -= w;
  }
  return pool[pool.length - 1]!;
}

/**
 * Returns the reminder interval in ms for an incomplete todo.
 * Closer deadlines remind more frequently.
 */
export function computeTodoReminderIntervalMs(dueAt: Date | null, now: Date = new Date()): number {
  const hour = 60 * 60 * 1000;
  const minute = 60 * 1000;
  if (!dueAt) return 12 * hour;

  const remainingMs = dueAt.getTime() - now.getTime();
  if (remainingMs <= 30 * minute) return 5 * minute;
  if (remainingMs <= 2 * hour) return 15 * minute;
  if (remainingMs <= 6 * hour) return 45 * minute;
  if (remainingMs <= 24 * hour) return 2 * hour;
  return 6 * hour;
}

export function isTodoReminderDue(
  dueAt: Date | null,
  lastRemindedAt: Date | null,
  now: Date = new Date(),
): boolean {
  if (!dueAt) return false;
  if (!lastRemindedAt) {
    // Only proactively remind once within 24h of the deadline (or overdue).
    return dueAt.getTime() - now.getTime() <= 24 * 60 * 60 * 1000;
  }
  const intervalMs = computeTodoReminderIntervalMs(dueAt, now);
  return now.getTime() - lastRemindedAt.getTime() >= intervalMs;
}

export function classifyBalanceTier(input: {
  remainingRatio: number | null;
  remainingAmount: number | null;
  thresholds: PetBalanceThresholds;
}): PetBalanceTier {
  const { remainingRatio, remainingAmount, thresholds } = input;
  if (remainingRatio === null && remainingAmount === null) return 'unknown';

  const ratioCritical = remainingRatio !== null && remainingRatio <= thresholds.criticalRatio;
  const amountCritical = remainingAmount !== null && remainingAmount <= thresholds.criticalAmount;
  if (ratioCritical || amountCritical) return 'critical';

  const ratioLow = remainingRatio !== null && remainingRatio <= thresholds.lowRatio;
  const amountLow = remainingAmount !== null && remainingAmount <= thresholds.lowAmount;
  if (ratioLow || amountLow) return 'low';

  if (remainingRatio !== null && remainingRatio >= 0.6) return 'abundant';
  return 'healthy';
}

function splitChineseOrLatinSentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const parts = normalized.match(/[^。！？.!?\n]+[。！？.!?]?/g) ?? [normalized];
  return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * Formats system notification title/body according to REQ-054:
 * - title prefers sessionName, falling back to eventName;
 * - completed replies keep the first sentence and extend if shorter than 12 chars;
 * - approval / question alerts prefix「需要批准：」「待回答：」.
 */
export function formatPetNotification(input: {
  kind: 'completed' | 'approval' | 'question' | 'todo' | 'balance';
  sessionName?: string | null;
  eventName: string;
  content: string;
  sessionId?: string | null;
  threadId?: string | null;
}): PetNotificationPayload {
  const title = input.sessionName?.trim() || input.eventName.trim() || 'DoFwd Pet 提醒';
  const cleaned = input.content.replace(/\s+/g, ' ').trim();

  let body = cleaned;
  if (input.kind === 'completed') {
    const sentences = splitChineseOrLatinSentences(cleaned);
    if (sentences.length > 0) {
      let combined = sentences[0]!;
      let index = 1;
      while (combined.length < 12 && index < sentences.length && combined.length < 80) {
        combined = `${combined} ${sentences[index]!}`;
        index += 1;
      }
      body = combined.slice(0, 140);
    } else {
      body = '任务已完成，点击返回查看详情。';
    }
  } else if (input.kind === 'approval') {
    body = `需要批准：${(cleaned || '有操作等待你确认').slice(0, 120)}`;
  } else if (input.kind === 'question') {
    body = `待回答：${(cleaned || 'AI 员工在等待你的补充').slice(0, 120)}`;
  } else {
    body = cleaned.slice(0, 140);
  }

  return {
    title,
    body,
    kind: input.kind,
    sessionId: input.sessionId ?? null,
    threadId: input.threadId ?? null,
  };
}

const PRIVATE_IPV4_PATTERNS = [
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./,
];

/**
 * Rejects loopback, link-local, RFC1918 private IPs, and non-HTTP(S) schemes
 * to prevent SSRF from user-configured balance endpoints.
 */
export function assertSafeExternalHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new DomainError('VALIDATION_ERROR', '余额查询地址格式不正确', { operation: 'pet.balance.url' });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DomainError('VALIDATION_ERROR', '仅支持 http 或 https 外部地址', { operation: 'pet.balance.url' });
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === '::1' ||
    hostname.startsWith('fe80:') ||
    hostname.startsWith('fc') ||
    hostname.startsWith('fd') ||
    PRIVATE_IPV4_PATTERNS.some((re) => re.test(hostname))
  ) {
    throw new DomainError('VALIDATION_ERROR', '出于安全限制，不能探测本机或内网地址', {
      operation: 'pet.balance.url',
    });
  }
  return parsed;
}
