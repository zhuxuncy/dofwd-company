import type { OperatingLiveStep, OperatingSessionLiveFeed } from '@dofwd-company/contracts';

export const DSH_TOOL_LABELS: Record<string, string> = {
  company_get_operating_goal_context: '读取目标与真实渠道数据',
  company_propose_cycle_plan: '制定并提交本轮白盒节点计划',
  company_update_operating_node_result: '回写节点白盒结论与产出',
  company_apply_annotation_replan: '按老板批注修订路线计划',
  company_submit_node_qa_review: '提交 A09 独立审查结论',
  company_web_search: '全网搜索调研资料',
  company_fetch_webpage: '抓取网页核验来源',
  company_explore_product: '巡检产品真实页面',
  company_list_product_accounts: '查询产品体验账号',
  company_get_brand_assets: '读取品牌视觉包与规范',
  company_create_campaign_draft: '起草渠道内容文案',
  company_update_campaign_draft: '更新渠道内容文案',
  company_save_visual_storyboard: '制定图片组企划表',
  company_advance_campaign_stage: '推进创作阶段',
  company_design_cards: '渲染视觉卡片',
  company_generate_image: '生成配图素材',
  company_inspect_image: '视觉自检配图质量',
  company_list_channels: '读取渠道账号列表',
  company_get_channel_analytics: '读取渠道同步数据',
  company_list_campaigns: '查看推广作品列表',
  company_get_campaign: '读取推广作品详情',
  company_search_knowledge: '检索公司知识库',
  company_search_evidence: '检索事实依据',
  company_search_memories: '检索经验记忆库',
  company_save_workspace_item: '保存报告/资料至工作空间',
  company_backfill_campaign_publish_url: '回填发布链接',
  company_run_campaign_guardrails: '运行发布红线质检',
  todo_write: '规划执行清单',
  search_episodes: '检索历史会话记忆',
  company_search_episodes: '检索历史会话记忆',
  list_workspace_items: '浏览工作空间资料',
  company_list_workspace_items: '浏览工作空间资料',
  read_workspace_item: '阅读工作空间资料',
  company_read_workspace_item: '阅读工作空间资料',
  list_tasks: '查看公司待办任务',
  company_list_tasks: '查看公司待办任务',
  company_grep_assets: '全文检索公司资料',
  company_submit_advisory_opinion: '提交独立审查意见',
  company_submit_memory_candidate: '提炼候选经验',
  company_request_human_confirmation: '发起人工确认审批',
  company_put_node_into_watch: '转入持续观察巡检',
  company_list_capabilities: '查看可用专业能力包',
  company_resolve_capability_plan: '解析本轮工作方式',
  company_share_workspace_item: '共享工作空间资料',
  company_promote_workspace_to_knowledge: '沉淀至公司知识库',
  web_search: '全网搜索资料',
  fetch_url: '抓取网页核验来源',
  read_image: '查看配图画面自检',
  subagent: '委派专职 AI 员工协同',
  wait_agent: '等待协作同事完成任务',
  skill: '读取专业技能规范',
};

export interface RawDshEventPart {
  type?: string;
  text?: string;
  thinking?: string;
  reasoning?: string;
}

export interface RawDshEventRecord {
  event?: {
    type?: string;
    seq?: number;
    timestampMs?: number;
    data?: {
      callId?: string;
      name?: string;
      arguments?: string;
      error?: { reason?: string; message?: string };
      message?: {
        role?: string;
        toolCallId?: string;
        isError?: boolean;
        content?: Array<RawDshEventPart>;
      };
    };
  };
}

const STEER_PREFIX = '【老板运行中即时纠偏】';
const STEER_SUFFIX = '请在不丢弃已完成有效成果的前提下';

function extractTextFromParts(parts: RawDshEventPart[] | undefined): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => (!p?.type || p.type === 'text') && typeof p?.text === 'string')
    .map((p) => p.text!.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function extractThinkingFromParts(parts: RawDshEventPart[] | undefined): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => p?.type === 'thinking' || p?.type === 'reasoning')
    .map((p) => (p.thinking ?? p.reasoning ?? p.text ?? '').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function buildToolCallArgs(
  toolName: string,
  rawArgs: string | undefined,
): { inputSummary?: string; detail?: string } {
  if (!rawArgs || !rawArgs.trim()) return {};
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (toolName === 'todo_write' && Array.isArray(parsed.todos)) {
      const summary = `共 ${parsed.todos.length} 项待办`;
      return { inputSummary: summary, detail: summary };
    }
    const candidates = [
      parsed.query,
      parsed.keyword,
      parsed.topic,
      parsed.title,
      parsed.url,
      parsed.path,
      parsed.nodeKey,
    ];
    for (const val of candidates) {
      if (typeof val === 'string' && val.trim()) {
        const clean = val.trim().slice(0, 180);
        return { inputSummary: clean, detail: clean.slice(0, 100) };
      }
    }
    const compact = JSON.stringify(parsed);
    if (compact && compact !== '{}') {
      // Avoid dumping opaque UUID-only JSON payloads into collapsed single-line row details.
      return { inputSummary: compact.slice(0, 180), detail: undefined };
    }
  } catch {
    const clean = rawArgs.trim().slice(0, 180);
    return { inputSummary: clean, detail: clean.slice(0, 100) };
  }
  return {};
}

/**
 * Pure parser converting raw DSH session events into a whitebox live feed
 * suitable for real-time thinking display, expandable tool logs, error details,
 * and echoed boss steer messages. Extracted for direct unit testing.
 */
export function parseDshActivityEvents(
  sessionId: string,
  records: RawDshEventRecord[],
): OperatingSessionLiveFeed {
  const sorted = (Array.isArray(records) ? records : [])
    .map((w) => w?.event)
    .filter((ev): ev is NonNullable<typeof ev> => Boolean(ev))
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  let running = false;
  let turnEnded = false;
  let lastAssistantText = '';
  let latestThinkingText = '';
  const steps: OperatingLiveStep[] = [];
  const stepByCallId = new Map<string, OperatingLiveStep>();

  for (const ev of sorted) {
    const seq = typeof ev.seq === 'number' ? ev.seq : 0;
    const timestampMs = typeof ev.timestampMs === 'number' ? ev.timestampMs : undefined;

    if (ev.type === 'turn/start') {
      running = true;
      turnEnded = false;
      steps.push({ seq, kind: 'turn', label: 'AI 开始本轮执行', status: 'running', timestampMs });
    } else if (ev.type === 'turn/end') {
      running = false;
      turnEnded = true;
      for (const s of steps) {
        if (s.kind === 'turn' && s.status === 'running') {
          s.status = 'done';
        }
      }
      steps.push({ seq, kind: 'turn', label: 'AI 完成本轮执行', status: 'done', timestampMs });
    } else if (ev.type === 'tool/call') {
      const toolName = typeof ev.data?.name === 'string' ? ev.data.name : '';
      const callId = typeof ev.data?.callId === 'string' ? ev.data.callId : '';
      const bareName = toolName.replace(/^company_/, '');
      const label =
        DSH_TOOL_LABELS[toolName] ??
        DSH_TOOL_LABELS[bareName] ??
        (toolName ? `执行操作：${bareName}` : '执行操作');
      const { inputSummary, detail } = buildToolCallArgs(toolName, ev.data?.arguments);
      const entry: OperatingLiveStep = {
        seq,
        kind: 'tool',
        label,
        detail,
        inputSummary,
        toolName: toolName || undefined,
        status: 'running',
        timestampMs,
      };
      steps.push(entry);
      if (callId) stepByCallId.set(callId, entry);
    } else if (ev.type === 'tool/result') {
      const callId =
        typeof ev.data?.message?.toolCallId === 'string' ? ev.data.message.toolCallId : '';
      const failed = ev.data?.message?.isError === true;
      const contentText = extractTextFromParts(ev.data?.message?.content);
      const errorText =
        (typeof ev.data?.error?.reason === 'string' && ev.data.error.reason.trim()) ||
        (typeof ev.data?.error?.message === 'string' && ev.data.error.message.trim()) ||
        (failed ? contentText : '');
      const target = callId ? stepByCallId.get(callId) : undefined;
      if (target) {
        target.status = failed ? 'error' : 'done';
        if (failed) {
          const detail = (errorText || '工具执行返回异常').trim();
          target.errorDetail = detail.slice(0, 800);
          target.detail = detail.slice(0, 120);
        } else if (contentText) {
          target.resultPreview = contentText.slice(0, 600);
        }
      }
    } else if (ev.type === 'assistant/message' && ev.data?.message?.role === 'assistant') {
      const parts = ev.data.message.content;
      const thinkingText = extractThinkingFromParts(parts);
      if (thinkingText) {
        latestThinkingText = thinkingText;
        steps.push({
          seq,
          kind: 'thinking',
          label: 'AI 实时思考',
          detail: thinkingText.slice(0, 160),
          resultPreview: thinkingText.slice(0, 1200),
          status: 'done',
          timestampMs,
        });
      }
      const text = extractTextFromParts(parts);
      if (text) {
        lastAssistantText = text;
        steps.push({
          seq,
          kind: 'message',
          label: '阶段思考与输出',
          detail: text.slice(0, 160),
          resultPreview: text.slice(0, 1600),
          status: 'done',
          timestampMs,
        });
      }
    } else if (ev.type === 'user/message' && ev.data?.message?.role === 'user') {
      const text = extractTextFromParts(ev.data.message.content);
      if (text.startsWith(STEER_PREFIX)) {
        const body = text.slice(STEER_PREFIX.length).trim();
        const suffixIdx = body.indexOf(STEER_SUFFIX);
        const steerText = (suffixIdx >= 0 ? body.slice(0, suffixIdx) : body).trim();
        if (steerText) {
          steps.push({
            seq,
            kind: 'steer',
            label: '老板实时纠偏',
            detail: steerText.slice(0, 200),
            resultPreview: steerText,
            status: 'done',
            timestampMs,
          });
        }
      }
    }
  }

  if (turnEnded) {
    for (const s of steps) {
      if (s.kind === 'turn' && s.status === 'running') {
        s.status = 'done';
      }
    }
  }

  return {
    sessionId,
    running,
    turnEnded,
    steps: steps.slice(-50),
    lastAssistantText,
    ...(latestThinkingText ? { latestThinkingText } : {}),
    rawEventCount: sorted.length,
  };
}
