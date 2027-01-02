import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDshActivityEvents } from './activity-feed.js';

test('parseDshActivityEvents extracts thinking, full text, tool results, errors, steer, and Chinese labels', () => {
  const longText = `阶段结论：${'多工具搬运痛点调研已汇总核心证据。'.repeat(18)}`;
  assert.ok(longText.length > 200);

  const feed = parseDshActivityEvents('sess-req077', [
    {
      event: {
        type: 'turn/start',
        seq: 1,
      },
    },
    {
      event: {
        type: 'tool/call',
        seq: 2,
        data: {
          callId: 'c1',
          name: 'todo_write',
          arguments: JSON.stringify({ todos: [{ id: 1 }, { id: 2 }, { id: 3 }] }),
        },
      },
    },
    {
      event: {
        type: 'tool/result',
        seq: 3,
        data: {
          message: {
            toolCallId: 'c1',
            isError: false,
            content: [{ type: 'text', text: '已保存 3 项执行清单' }],
          },
        },
      },
    },
    {
      event: {
        type: 'tool/call',
        seq: 4,
        data: {
          callId: 'c2',
          name: 'company_explore_product',
          arguments: JSON.stringify({ url: 'https://airumo.cn/zh/help/' }),
        },
      },
    },
    {
      event: {
        type: 'tool/result',
        seq: 5,
        data: {
          message: {
            toolCallId: 'c2',
            isError: true,
            content: [{ type: 'text', text: '页面加载超时（ERR_TIMED_OUT）' }],
          },
        },
      },
    },
    {
      event: {
        type: 'tool/call',
        seq: 6,
        data: {
          callId: 'c3',
          name: 'search_episodes',
          arguments: JSON.stringify({ query: '多AI协作' }),
        },
      },
    },
    {
      event: {
        type: 'user/message',
        seq: 7,
        data: {
          message: {
            role: 'user',
            content: [
              {
                type: 'text',
                text: '【老板运行中即时纠偏】\n请补充真实职场切屏复制粘贴的例子\n\n请在不丢弃已完成有效成果的前提下，立即按上述纠偏意见调整当前步骤方向并更新产出。',
              },
            ],
          },
        },
      },
    },
    {
      event: {
        type: 'assistant/message',
        seq: 8,
        data: {
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: '先核对已有产品证据，再补充职场切屏痛点例子。' },
              { type: 'text', text: longText },
            ],
          },
        },
      },
    },
  ]);

  assert.equal(feed.running, true);
  assert.equal(feed.turnEnded, false);
  assert.equal(feed.lastAssistantText, longText, 'must preserve full assistant text without 140-char truncation');
  assert.equal(feed.latestThinkingText, '先核对已有产品证据，再补充职场切屏痛点例子。');

  const todoStep = feed.steps.find((s) => s.toolName === 'todo_write');
  assert.equal(todoStep?.label, '规划执行清单');
  assert.equal(todoStep?.inputSummary, '共 3 项待办');
  assert.equal(todoStep?.resultPreview, '已保存 3 项执行清单');
  assert.equal(todoStep?.status, 'done');

  const exploreStep = feed.steps.find((s) => s.toolName === 'company_explore_product');
  assert.equal(exploreStep?.status, 'error');
  assert.equal(exploreStep?.errorDetail, '页面加载超时（ERR_TIMED_OUT）');

  const epStep = feed.steps.find((s) => s.toolName === 'search_episodes');
  assert.equal(epStep?.label, '检索历史会话记忆');

  const steerStep = feed.steps.find((s) => s.kind === 'steer');
  assert.equal(steerStep?.label, '老板实时纠偏');
  assert.equal(steerStep?.resultPreview, '请补充真实职场切屏复制粘贴的例子');

  const thinkingStep = feed.steps.find((s) => s.kind === 'thinking');
  assert.equal(thinkingStep?.label, 'AI 实时思考');
});

test('parseDshActivityEvents closes turn/start on turn/end, maps company_* labels, and hides UUID-only JSON from collapsed detail', () => {
  const feed = parseDshActivityEvents('sess-qa-polish', [
    { event: { type: 'turn/start', seq: 1 } },
    {
      event: {
        type: 'tool/call',
        seq: 2,
        data: {
          callId: 'c1',
          name: 'company_read_workspace_item',
          arguments: JSON.stringify({
            itemId: 'dd24b12b-1d65-413f-9b19-39bdaeee0cef',
            maxChars: 16000,
          }),
        },
      },
    },
    {
      event: {
        type: 'tool/call',
        seq: 3,
        data: {
          callId: 'c2',
          name: 'company_get_operating_goal_context',
          arguments: JSON.stringify({ goalId: '06debcb0-320f-4913-8652-e1ae18dd6ce6' }),
        },
      },
    },
    { event: { type: 'turn/end', seq: 4 } },
  ]);

  assert.equal(feed.turnEnded, true);
  assert.equal(feed.running, false);

  const startStep = feed.steps.find((s) => s.kind === 'turn' && s.seq === 1);
  assert.equal(startStep?.status, 'done', 'turn/start must not stay spinning after turn/end');

  const readStep = feed.steps.find((s) => s.toolName === 'company_read_workspace_item');
  assert.equal(readStep?.label, '阅读工作空间资料');
  assert.equal(readStep?.detail, undefined, 'UUID-only args must not clutter collapsed detail');
  assert.ok(readStep?.inputSummary?.includes('dd24b12b'), 'expanded inputSummary preserves raw args');

  const ctxStep = feed.steps.find((s) => s.toolName === 'company_get_operating_goal_context');
  assert.equal(ctxStep?.detail, undefined, 'goalId-only JSON must not leak into collapsed detail');
});
