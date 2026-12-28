import assert from 'node:assert/strict';
import test from 'node:test';
import { AI_ROLE_KEYS, OFFICIAL_SKILLS, renderSkillMarkdown, type SkillDefinition } from '@dofwd-company/contracts';
import { assembleRoleContext, rankSkillsForTask } from './context-assembler.js';
import { AGENT_RUNTIME_META, runRoleAgentTurn } from './harness-runner.js';
import {
  getOfficialRuntimeSkillAssets,
  loadOfficialSkillPackages,
  readOfficialSkillFileContent,
} from './skill-loader.js';

function makeSkills(roleKey: SkillDefinition['roleKey'], keys?: string[]): SkillDefinition[] {
  return OFFICIAL_SKILLS.filter((s) => s.roleKey === roleKey).map((s) => ({
    ...s,
    id: `official:${s.skillKey}`,
    source: 'platform' as const,
    guardChecklist: [...s.guardChecklist],
    enabled: keys ? keys.includes(s.skillKey) : s.defaultEnabled,
    skillMd: renderSkillMarkdown({
      name: s.name,
      skillKey: s.skillKey,
      roleKey: s.roleKey,
      triggerHint: s.triggerHint,
      instructions: s.instructions,
      outputFormat: s.outputFormat,
      guardChecklist: s.guardChecklist,
      defaultEnabled: s.defaultEnabled,
      version: s.version,
    }),
    files: [],
  }));
}

test('loadOfficialSkillPackages loads all 22 disk SKILL.md packages and full v2 positioning + content assets', () => {
  const packages = loadOfficialSkillPackages({ bypassCache: true });
  assert.equal(packages.length, OFFICIAL_SKILLS.length);
  const withFiles = packages.filter((p) => p.files.length > 0);
  assert.ok(withFiles.length >= 13, `expected >= 13 official skills with assets, got ${withFiles.length}`);

  const positioningPkgs = packages.filter((p) => p.roleKey === 'role_a07');
  assert.equal(positioningPkgs.length, 4);
  for (const pkg of positioningPkgs) {
    assert.equal(pkg.version, 2, `${pkg.skillKey} should be v2`);
    assert.ok(pkg.files.some((f) => f.category === 'reference'), `${pkg.skillKey} needs a reference`);
    assert.ok(pkg.files.some((f) => f.category === 'template'), `${pkg.skillKey} needs a template`);
  }

  const contentPkgs = packages.filter((p) => p.roleKey === 'role_a04');
  assert.equal(contentPkgs.length, 13);
  for (const pkg of contentPkgs) {
    const expectedVersion =
      pkg.skillKey === 'content.short_post' ||
      pkg.skillKey === 'content.video_production' ||
      pkg.skillKey === 'content.humanize_polish' ||
      pkg.skillKey === 'content.social_card_design'
        ? 1
        : 2;
    assert.equal(pkg.version, expectedVersion, `${pkg.skillKey} version mismatch`);
    assert.ok(pkg.files.some((f) => f.category === 'reference'), `${pkg.skillKey} needs a reference`);
    assert.ok(pkg.files.some((f) => f.category === 'template'), `${pkg.skillKey} needs a template`);
  }

  const xhs = readOfficialSkillFileContent('content.xiaohongshu_note', 'references/examples.md');
  assert.ok(xhs);
  assert.ok(xhs.content.includes('小红书种草图文'));

  // Traversal attempt must return null.
  assert.equal(readOfficialSkillFileContent('content.xiaohongshu_note', '../SKILL.md'), null);
});

test('rankSkillsForTask and assembleRoleContext route matched skills full and compact unrelated ones', () => {
  const allContentSkills = makeSkills(
    'role_a04',
    OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a04').map((s) => s.skillKey),
  );
  const ranked = rankSkillsForTask(allContentSkills, '帮我写一篇小红书种草笔记');
  const xhs = ranked.find((r) => r.skill.skillKey === 'content.xiaohongshu_note');
  const compliance = ranked.find((r) => r.skill.skillKey === 'content.compliance_self_check');
  const wechat = ranked.find((r) => r.skill.skillKey === 'content.wechat_article');
  const video = ranked.find((r) => r.skill.skillKey === 'content.short_video_script');

  assert.equal(xhs?.mode, 'full');
  assert.equal(compliance?.mode, 'full');
  assert.equal(wechat?.mode, 'compact');
  assert.equal(video?.mode, 'compact');

  const assets = getOfficialRuntimeSkillAssets(allContentSkills.map((s) => s.skillKey));
  const assembled = assembleRoleContext({
    roleKey: 'role_a04',
    skills: allContentSkills,
    skillAssets: assets,
    taskPrompt: '帮我写一篇小红书种草笔记',
  });
  assert.ok(assembled.loadedFilesBySkill['content.xiaohongshu_note']?.length);
  assert.ok(assembled.loadedFilesBySkill['content.compliance_self_check']?.length);
  assert.equal(assembled.loadedFilesBySkill['content.short_video_script'], undefined);
  assert.equal(assembled.loadedFilesBySkill['content.zhihu_answer'], undefined);

  const shortPostAssembled = assembleRoleContext({
    roleKey: 'role_a04',
    skills: allContentSkills,
    skillAssets: assets,
    taskPrompt: '写一条即刻短帖介绍产品核心价值，并做合规自检',
  });
  assert.ok(shortPostAssembled.loadedFilesBySkill['content.short_post']?.length === 2);
  assert.ok(shortPostAssembled.loadedFilesBySkill['content.compliance_self_check']?.length === 2);
  assert.equal(shortPostAssembled.loadedFilesBySkill['content.wechat_article'], undefined);
  assert.equal(shortPostAssembled.loadedFilesBySkill['content.xiaohongshu_note'], undefined);
});

test('assembleRoleContext keeps hard guardrails and evidence intact, injects skill assets, and excludes scripts', () => {
  const skills = makeSkills('role_a04', ['content.xiaohongshu_note', 'content.compliance_self_check']);
  const officialAssets = getOfficialRuntimeSkillAssets(skills.map((s) => s.skillKey));
  assert.ok(officialAssets.length >= 2);

  const result = assembleRoleContext({
    roleKey: 'role_a04',
    skills,
    skillAssets: officialAssets,
    hardGuardrailsText: '严禁承诺100%转化率',
    evidenceText: '[EV-001] 实测支持多人协作',
    taskPrompt: '写一篇小红书',
    extraContextText: '补充参考'.repeat(5000),
    maxSystemChars: 16_000,
  });

  const combined = result.sections.map((s) => s.text).join('\n');
  assert.ok(combined.includes('严禁承诺100%转化率'));
  assert.ok(combined.includes('[EV-001] 实测支持多人协作'));
  assert.ok(combined.includes('references/examples.md'));
  assert.ok(combined.includes('templates/note-template.md'));
  assert.ok(result.loadedFilesBySkill['content.xiaohongshu_note']?.includes('references/examples.md'));
  assert.equal(result.truncated, true);
  assert.ok(result.guardChecklistCount > 0);
});

test('runRoleAgentTurn records loadedFiles in traceStep inside DeepSeek Harness Cordis scope', async () => {
  const skills = makeSkills('role_a04', ['content.xiaohongshu_note', 'content.compliance_self_check']);
  const skillAssets = getOfficialRuntimeSkillAssets(['content.xiaohongshu_note']);
  let capturedSystem = '';
  let capturedPrompt = '';
  let capturedRequestId = '';

  const out = await runRoleAgentTurn({
    stepKey: 'copy',
    roleKey: 'role_a04',
    skills,
    skillAssets,
    knowledgeDocs: [
      {
        id: 'k-ent-1',
        source: 'enterprise',
        title: '小红书结构参考',
        category: 'channel_rule',
        summary: '反差开头',
        content: '首行直接点出多窗口痛点',
      },
    ],
    memories: [
      {
        id: 'm-1',
        title: '统一空间对比点击更高',
        lessonText: '用前后对比场景开头更容易引发评论',
        roleKey: 'role_a04',
      },
    ],
    evidenceCodes: ['EV-001'],
    evidenceText: '[EV-001 v1] AIRumo 支持统一会话空间',
    hardGuardrailsText: '禁止夸大效果（包含字面量 {{brace}} 也应安全渲染）',
    taskPrompt: '生成小红书笔记',
    gatewayInfer: async (req) => {
      capturedSystem = req.systemPrompt ?? '';
      capturedPrompt = req.prompt;
      capturedRequestId = req.requestId;
      return {
        request: {
          id: 'req-db-1',
          requestId: req.requestId,
          model: 'deepseek-flash',
          status: 'succeeded',
          inputTokens: 120,
          outputTokens: 80,
          responseText: '成稿内容 OK',
          errorMessage: null,
          finishReason: 'stop',
        },
        idempotent: false,
      };
    },
    enterpriseId: 'ent-1',
    userId: 'user-1',
    requestId: 'trace-test-1',
    purpose: 'campaign.copy',
  });

  assert.equal(out.text, '成稿内容 OK');
  assert.equal(capturedRequestId, 'trace-test-1');
  assert.equal(capturedPrompt, '生成小红书笔记');
  assert.ok(capturedSystem.includes('小红书种草图文'));
  assert.ok(capturedSystem.includes('合规与禁区承诺自检'));
  assert.ok(capturedSystem.includes('{{brace}}'));
  assert.ok(capturedSystem.includes('references/examples.md'));
  assert.ok(capturedSystem.includes('小红书结构参考'));
  assert.ok(capturedSystem.includes('统一空间对比点击更高'));
  assert.equal(out.traceStep.knowledgeDocs?.[0]?.id, 'k-ent-1');
  assert.equal(out.traceStep.memories?.[0]?.id, 'm-1');
  assert.equal(out.traceStep.runtimeEngine, AGENT_RUNTIME_META.engine);
  assert.equal(out.traceStep.runtimeVersion, AGENT_RUNTIME_META.version);
  assert.equal(out.traceStep.skills.length, 2);
  const xhsTrace = out.traceStep.skills.find((s) => s.skillKey === 'content.xiaohongshu_note');
  assert.ok(xhsTrace?.loadedFiles?.includes('references/examples.md'));
  assert.deepEqual(out.traceStep.evidenceCodes, ['EV-001']);
  assert.equal(out.traceStep.modelRequestId, 'trace-test-1');
  assert.equal(out.traceStep.model, 'deepseek-flash');
});

test('runRoleAgentTurn streams reasoning-delta and text-delta in real time and forwards images', async () => {
  const skills = makeSkills('role_a07', ['positioning.core_angle']);
  const deltas: Array<{ kind: 'thinking' | 'text'; delta: string }> = [];
  let capturedImageCount = 0;

  const out = await runRoleAgentTurn({
    stepKey: 'chat:stream',
    roleKey: 'role_a07',
    skills,
    evidenceCodes: [],
    taskPrompt: '请分析这张图片并输出结论',
    images: [{ mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=', name: 'shot.png' }],
    fileContextText: '[附件: notes.md]\n这是补充说明内容',
    gatewayInfer: async () => {
      throw new Error('should use gatewayInferStream');
    },
    gatewayInferStream: async (req, onDelta) => {
      capturedImageCount = req.images?.length ?? 0;
      onDelta({ kind: 'thinking', delta: '第一步' });
      onDelta({ kind: 'thinking', delta: '分析图片' });
      onDelta({ kind: 'text', delta: '结论：' });
      onDelta({ kind: 'text', delta: '界面清晰' });
      return {
        request: {
          id: 'req-stream-1',
          requestId: req.requestId,
          model: 'mock-reasoner-v1',
          status: 'succeeded',
          inputTokens: 80,
          outputTokens: 30,
          responseText: '结论：界面清晰',
          reasoningText: '第一步分析图片',
          errorMessage: null,
          finishReason: 'stop',
        },
        idempotent: false,
      };
    },
    onStreamDelta: (d) => deltas.push(d),
    enterpriseId: 'ent-stream',
    requestId: 'stream-test-1',
    purpose: 'chat.role_a07',
  });

  assert.equal(capturedImageCount, 1);
  assert.equal(out.reasoningText, '第一步分析图片');
  assert.equal(out.text, '结论：界面清晰');
  assert.deepEqual(deltas, [
    { kind: 'thinking', delta: '第一步' },
    { kind: 'thinking', delta: '分析图片' },
    { kind: 'text', delta: '结论：' },
    { kind: 'text', delta: '界面清晰' },
  ]);
});

test('all 36 official skill packages cover all 10 AI roles with references and templates and route new keywords', () => {
  const packages = loadOfficialSkillPackages();
  assert.equal(packages.length, 36);
  assert.equal(OFFICIAL_SKILLS.length, 36);

  for (const roleKey of AI_ROLE_KEYS) {
    const rolePkgs = packages.filter((p) => p.roleKey === roleKey);
    assert.ok(rolePkgs.length >= 2, `role ${roleKey} should have >= 2 official skills, got ${rolePkgs.length}`);
  }

  for (const seed of OFFICIAL_SKILLS) {
    const pkg = packages.find((p) => p.skillKey === seed.skillKey);
    assert.ok(pkg, `missing disk package for ${seed.skillKey}`);
    const hasRef = pkg.files.some((f) => f.relativePath.startsWith('references/'));
    const hasTpl = pkg.files.some((f) => f.relativePath.startsWith('templates/'));
    assert.ok(hasRef, `${seed.skillKey} should include references/`);
    assert.ok(hasTpl, `${seed.skillKey} should include templates/`);
  }

  const contentAll = makeSkills(
    'role_a04',
    OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a04').map((s) => s.skillKey),
  );
  const visualRanked = rankSkillsForTask(contentAll, '检查视频faststart封装与3:4安全区');
  assert.equal(visualRanked.find((r) => r.skill.skillKey === 'visual.multi_ratio_adapt')?.mode, 'full');
  assert.equal(visualRanked.find((r) => r.skill.skillKey === 'content.xiaohongshu_note')?.mode, 'compact');

  const humanizeRanked = rankSkillsForTask(contentAll, '帮我润色去AI味，让表达更自然像真人分享');
  assert.equal(humanizeRanked.find((r) => r.skill.skillKey === 'content.humanize_polish')?.mode, 'full');
  assert.equal(humanizeRanked.find((r) => r.skill.skillKey === 'visual.cover_composition')?.mode, 'compact');

  const videoRanked = rankSkillsForTask(contentAll, '制作视频项目，分镜配音剪辑时间线并导成片mp4');
  assert.equal(videoRanked.find((r) => r.skill.skillKey === 'content.video_production')?.mode, 'full');
  assert.equal(videoRanked.find((r) => r.skill.skillKey === 'visual.brand_consistency')?.mode, 'compact');

  const cardRanked = rankSkillsForTask(contentAll, '帮我做一套小红书3:4高清中文轮播卡片和对比图排版');
  assert.equal(cardRanked.find((r) => r.skill.skillKey === 'content.social_card_design')?.mode, 'full');
  assert.equal(cardRanked.find((r) => r.skill.skillKey === 'content.wechat_article')?.mode, 'compact');

  const growthRanked = rankSkillsForTask(makeSkills('role_a05', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a05').map((s) => s.skillKey)), '规划多平台防重分发与utm归因');
  assert.equal(growthRanked.find((r) => r.skill.skillKey === 'growth.channel_pacing')?.mode, 'full');

  const analyticsRanked = rankSkillsForTask(makeSkills('role_a03', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a03').map((s) => s.skillKey)), '出一份第1天第7天同龄cohort复盘周报');
  assert.equal(analyticsRanked[0]?.skill.skillKey, 'analytics.roi_cost_review');

  const ledgerRanked = rankSkillsForTask(makeSkills('role_a03', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a03').map((s) => s.skillKey)), '独立核算迟到凭证去重并核查未知收入');
  assert.equal(ledgerRanked.find((r) => r.skill.skillKey === 'ledger.independent_reconciliation_opinion')?.mode, 'full');

  const gmRanked = rankSkillsForTask(makeSkills('role_a01', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a01').map((s) => s.skillKey)), '共享预算竞争最后一份额度发生平局需L3升级');
  assert.equal(gmRanked.find((r) => r.skill.skillKey === 'gm.budget_arbitration_escalation')?.mode, 'full');
  assert.ok((gmRanked.find((r) => r.skill.skillKey === 'gm.budget_arbitration_escalation')?.score ?? 0) >= 8);

  const researchRanked = rankSkillsForTask(makeSkills('role_a02', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a02').map((s) => s.skillKey)), '搜集反证证伪当前假设');
  assert.equal(researchRanked[0]?.skill.skillKey, 'research.counter_evidence_challenge');

  const bizRanked = rankSkillsForTask(makeSkills('role_a06', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a06').map((s) => s.skillKey)), '核对意向成交与实收到账三态口径');
  assert.equal(bizRanked.find((r) => r.skill.skillKey === 'business.pipeline_revenue_hygiene')?.mode, 'full');
  assert.ok((bizRanked.find((r) => r.skill.skillKey === 'business.pipeline_revenue_hygiene')?.score ?? 0) >= 8);

  const supportRanked = rankSkillsForTask(makeSkills('role_a08', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a08').map((s) => s.skillKey)), '执行S08脱敏反馈三分流排查统计漏报');
  assert.equal(supportRanked[0]?.skill.skillKey, 'support.feedback_three_way_triage');

  const reviewRanked = rankSkillsForTask(makeSkills('role_a09', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_a09').map((s) => s.skillKey)), '对T01修复草案做独立质检QA意见');
  assert.equal(reviewRanked.find((r) => r.skill.skillKey === 'review.delivery_qa_opinion')?.mode, 'full');
  assert.ok((reviewRanked.find((r) => r.skill.skillKey === 'review.delivery_qa_opinion')?.score ?? 0) >= 8);

  const techRanked = rankSkillsForTask(makeSkills('role_t01', OFFICIAL_SKILLS.filter((s) => s.roleKey === 'role_t01').map((s) => s.skillKey)), '评估数据库变更影响面与兼容性并编写可执行回退预案');
  assert.equal(techRanked[0]?.skill.skillKey, 'tech.impact_rollback_plan');
});

test('REQ-049: assembleRoleContext never slices an L4 memory mid-entry and records skippedMemories', () => {
  const skills = makeSkills('role_a05', ['growth.stoploss_budget']);
  const memory = {
    id: 'mem-guarded-1',
    title: '优先推广试用',
    lessonText: '在企业客户场景下优先引导试用可提升后续留存。'.repeat(25),
    roleKey: 'role_a05' as const,
    applicableScope: '仅企业版',
    counterExample: '不得向免费版推广',
  };

  // Generous budget: entire memory including scope & counterExample is kept
  const roomOk = assembleRoleContext({
    roleKey: 'role_a05',
    skills,
    knowledgeDocs: [
      {
        id: 'k-big',
        source: 'enterprise',
        title: '背景知识',
        category: 'methodology',
        summary: '背景',
        content: '知'.repeat(18_000),
      },
    ],
    memories: [memory],
    taskPrompt: '评估试用推广策略',
    maxSystemChars: 24_000,
  });
  const okText = roomOk.sections.map((s) => s.text).join('\n');
  assert.ok(okText.includes('优先推广试用'));
  assert.ok(okText.includes('仅企业版'));
  assert.ok(okText.includes('不得向免费版推广'));
  assert.equal(roomOk.skippedMemories.length, 0);

  // Tight budget: memory MUST be skipped atomically — NEVER keep title while dropping counterExample
  const roomTight = assembleRoleContext({
    roleKey: 'role_a05',
    skills,
    knowledgeDocs: [
      {
        id: 'k-big',
        source: 'enterprise',
        title: '背景知识',
        category: 'methodology',
        summary: '背景',
        content: '知'.repeat(23_200),
      },
    ],
    memories: [memory],
    taskPrompt: '评估试用推广策略',
    maxSystemChars: 24_000,
  });
  const tightText = roomTight.sections.map((s) => s.text).join('\n');
  assert.equal(tightText.includes('优先推广试用'), false);
  assert.equal(tightText.includes('仅企业版'), false);
  assert.equal(tightText.includes('不得向免费版推广'), false);
  assert.equal(roomTight.usedMemories.length, 0);
  assert.equal(roomTight.skippedMemories.length, 1);
  assert.equal(roomTight.skippedMemories[0]?.id, 'mem-guarded-1');
  assert.equal(roomTight.skippedMemories[0]?.reason, 'budget_exceeded');
});
