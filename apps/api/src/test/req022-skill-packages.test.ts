import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { OFFICIAL_SKILLS, renderSkillMarkdown } from '@dofwd-company/contracts';
import {
  auditLogs,
  createDb,
  deriveGatewayInternalToken,
  enterprises,
  loadRuntimeConfig,
  runMigrations,
  users,
} from '@dofwd-company/db';
import { buildZipArchive, parseAndValidateSkillZip } from '@dofwd-company/governance';
import { inArray } from 'drizzle-orm';
import { buildApp } from '../app.js';
import { RedisService } from '../services/redis.js';
import { StorageService } from '../services/s3.js';

function cookieHeader(res: { headers: Record<string, unknown> }, name: string): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const matched = list.find((item) => String(item).startsWith(`${name}=`));
  assert.ok(matched, `expected cookie ${name} to be set`);
  return String(matched).split(';')[0]!;
}

test('REQ-022 integration: standard Agent Skill packages, zip import/export, S3 attachments, untrusted script isolation & loadedFiles trace', async () => {
  const config = loadRuntimeConfig();
  await runMigrations(config.databaseUrl);
  await runMigrations(config.databaseUrl); // idempotency check for 0014

  const dbHandle = createDb(config.databaseUrl);
  const redis = new RedisService({
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword,
    prefix: `${config.redisPrefix}-req022-test`,
  });
  const storage = new StorageService({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    accessKey: config.s3AccessKey,
    secretKey: config.s3SecretKey,
  });

  const internalToken = deriveGatewayInternalToken(config.sessionSecret);
  const gatewayModuleUrl = pathToFileURL(
    resolve(config.repoRoot, 'apps/model-gateway/dist/server.js'),
  ).href;
  const { buildGatewayServer } = (await import(gatewayModuleUrl)) as {
    buildGatewayServer: (opts: {
      db: typeof dbHandle.db;
      masterKeyHex: string;
      internalToken: string;
    }) => Server;
  };
  const gateway = buildGatewayServer({
    db: dbHandle.db,
    masterKeyHex: config.gatewayMasterKey,
    internalToken,
  });
  await new Promise<void>((resolveListen) => gateway.listen(0, '127.0.0.1', resolveListen));
  const gwPort = (gateway.address() as AddressInfo).port;
  const gwUrl = `http://127.0.0.1:${gwPort}`;

  const app = await buildApp({
    dbHandle,
    redis,
    storage,
    sessionSecret: config.sessionSecret,
    gatewayUrl: gwUrl,
    registrationMode: 'open',
    runtimeMeta: { apiPort: 0, gatewayPort: gwPort, s3Bucket: config.s3Bucket },
  });

  const suffix = randomUUID().slice(0, 6);
  const pass = 'StrongPass123!';
  const createdUserIds: string[] = [];
  const createdEntIds: string[] = [];

  try {
    const regOwner = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `req022-owner-${suffix}@test.local`, displayName: '甲主理人', password: pass },
    });
    assert.equal(regOwner.statusCode, 201);
    createdUserIds.push(regOwner.json().user.id as string);
    const ownerCookie = cookieHeader(regOwner, 'dc_user_sid');

    const regOther = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: `req022-other-${suffix}@test.local`, displayName: '乙他司', password: pass },
    });
    assert.equal(regOther.statusCode, 201);
    createdUserIds.push(regOther.json().user.id as string);
    const otherCookie = cookieHeader(regOther, 'dc_user_sid');

    const entRes = await app.inject({
      method: 'POST',
      url: '/api/enterprises',
      headers: { cookie: ownerCookie },
      payload: {
        name: 'REQ022 技能包验收公司',
        slug: `req022-${suffix}`,
        template: 'robot-marketing',
        autoActivateTeam: true,
        productPreset: 'airumo',
      },
    });
    assert.equal(entRes.statusCode, 201);
    const entId = entRes.json().enterprise.id as string;
    createdEntIds.push(entId);

    // 1. Official skills load from disk with SKILL.md + references/templates
    const rolesRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/ai-roles`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(rolesRes.statusCode, 200);
    const skills = rolesRes.json().skills as Array<{
      skillKey: string;
      skillMd: string;
      files: Array<{ relativePath: string }>;
    }>;
    assert.equal(skills.length, OFFICIAL_SKILLS.length);
    const xhs = skills.find((s) => s.skillKey === 'content.xiaohongshu_note')!;
    assert.ok(xhs.skillMd.startsWith('---'));
    assert.ok(xhs.files.some((f) => f.relativePath === 'references/examples.md'));
    assert.ok(xhs.files.some((f) => f.relativePath === 'templates/note-template.md'));

    // Official file preview works
    const offFileRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/skills/official/content.xiaohongshu_note/files?path=references/examples.md`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(offFileRes.statusCode, 200);
    assert.ok(offFileRes.json().content.includes('小红书种草图文'));

    // Official skill export.zip round-trips cleanly
    const offExport = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/skills/content.xiaohongshu_note/export.zip`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(offExport.statusCode, 200);
    assert.equal(offExport.headers['content-type'], 'application/zip');
    const parsedOfficialZip = parseAndValidateSkillZip(offExport.rawPayload);
    assert.equal(parsedOfficialZip.parsedSkill.skillKey, 'content.xiaohongshu_note');
    assert.ok(parsedOfficialZip.files.some((f) => f.relativePath === 'references/examples.md'));

    // 2. Create custom skill directly via raw SKILL.md
    const rawCustomMd = renderSkillMarkdown({
      name: 'AIRumo 源码技能',
      skillKey: `custom.content.md_${suffix}`,
      roleKey: 'role_a04',
      triggerHint: '直接通过 SKILL.md 创建',
      instructions: '1. 直击效率痛点\n2. 保持口语真诚',
      outputFormat: '短段落',
      guardChecklist: ['禁止夸张表述'],
      version: 1,
    });
    const mdCreate = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/skills/custom`,
      headers: { cookie: ownerCookie },
      payload: { roleKey: 'role_a04', skillMd: rawCustomMd, enabled: true },
    });
    assert.equal(mdCreate.statusCode, 201);
    const mdSkillId = mdCreate.json().skill.id as string;
    assert.equal(mdCreate.json().skill.name, 'AIRumo 源码技能');

    // Upload reference file + script file via octet-stream
    const uploadRef = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/skills/custom/${mdSkillId}/files`,
      headers: {
        cookie: ownerCookie,
        'content-type': 'application/octet-stream',
        'x-file-category': 'reference',
        'x-file-name': encodeURIComponent('voice-guide.md'),
      },
      payload: Buffer.from('# 品牌语气规范\n简洁、克制、有温度', 'utf8'),
    });
    assert.equal(uploadRef.statusCode, 201);
    const refFileId = uploadRef.json().file.id as string;

    const uploadScript = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/skills/custom/${mdSkillId}/files`,
      headers: {
        cookie: ownerCookie,
        'content-type': 'application/octet-stream',
        'x-file-category': 'script',
        'x-file-name': encodeURIComponent('check.py'),
      },
      payload: Buffer.from('print("must never execute on host")', 'utf8'),
    });
    assert.equal(uploadScript.statusCode, 201);
    assert.equal(uploadScript.json().file.executionPolicy, 'disabled_untrusted');

    // Preview custom file works for owner, blocked 403 for other enterprise
    const previewOk = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/skills/custom/${mdSkillId}/files/${refFileId}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(previewOk.statusCode, 200);
    assert.ok(previewOk.json().content.includes('品牌语气规范'));

    const previewCross = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/skills/custom/${mdSkillId}/files/${refFileId}`,
      headers: { cookie: otherCookie },
    });
    assert.equal(previewCross.statusCode, 403);

    // 3. Zip import validation guards (missing SKILL.md & Zip Slip rejected 400)
    const missingMdZip = buildZipArchive([{ path: 'bad/references/only.md', content: 'hi' }]);
    const badRes1 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/skills/custom/import-zip?roleKey=role_a04`,
      headers: { cookie: ownerCookie, 'content-type': 'application/zip' },
      payload: missingMdZip,
    });
    assert.equal(badRes1.statusCode, 400);

    const slipZip = buildZipArchive([
      { path: '../evil/SKILL.md', content: '---\nname: 恶意包\nrole: role_a04\n---\nBad' },
    ]);
    const badRes2 = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/skills/custom/import-zip?roleKey=role_a04`,
      headers: { cookie: ownerCookie, 'content-type': 'application/zip' },
      payload: slipZip,
    });
    assert.equal(badRes2.statusCode, 400);

    // Valid zip import with SKILL.md + references + templates + scripts
    const validZip = buildZipArchive([
      {
        path: 'airumo-note/SKILL.md',
        content: renderSkillMarkdown({
          name: 'AIRumo 导入技能包',
          skillKey: `custom.content.zip_${suffix}`,
          roleKey: 'role_a04',
          triggerHint: '导入测试包',
          instructions: '按包内参考和模板产出内容',
          guardChecklist: ['不夸大功能'],
        }),
      },
      { path: 'airumo-note/references/examples.md', content: '# 导入示例\n真实痛点对比' },
      { path: 'airumo-note/templates/post.md', content: '# 模板\n{{标题}}' },
      { path: 'airumo-note/scripts/helper.js', content: 'console.log("untrusted")' },
    ]);
    const importRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/skills/custom/import-zip?roleKey=role_a04`,
      headers: { cookie: ownerCookie, 'content-type': 'application/zip' },
      payload: validZip,
    });
    assert.equal(importRes.statusCode, 201);
    assert.equal(importRes.json().importedFilesCount, 3);
    assert.equal(importRes.json().scriptsUntrustedCount, 1);
    const importedSkillKey = importRes.json().skill.skillKey as string;
    const importedFiles = importRes.json().skill.files as Array<{
      category: string;
      executionPolicy: string;
      relativePath: string;
    }>;
    assert.equal(importedFiles.find((f) => f.category === 'script')?.executionPolicy, 'disabled_untrusted');

    // Export custom imported package and verify round-trip
    const customExport = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/skills/${encodeURIComponent(importedSkillKey)}/export.zip`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(customExport.statusCode, 200);
    const reParsed = parseAndValidateSkillZip(customExport.rawPayload);
    assert.equal(reParsed.parsedSkill.name, 'AIRumo 导入技能包');
    assert.equal(reParsed.files.length, 3);

    // 4. Campaign generation loads references/templates and records loadedFiles in executionTraceJson (excluding scripts!)
    const provRes = await app.inject({
      method: 'POST',
      url: '/api/personal/models/providers',
      headers: { cookie: ownerCookie },
      payload: {
        vendor: 'synthetic_mock',
        name: '零费用模拟模型',
        defaultModel: 'synthetic-mock-v1',
        enabled: true,
        isDefault: true,
      },
    });
    const providerId = provRes.json().provider.id as string;

    const ctrlRes = await app.inject({
      method: 'GET',
      url: `/api/enterprises/${entId}/control`,
      headers: { cookie: ownerCookie },
    });
    const projectCode = ctrlRes.json().projects[0].code as string;

    const campRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns`,
      headers: { cookie: ownerCookie },
      payload: {
        projectCode,
        slug: `req022-camp-${suffix}`,
        title: 'AIRumo 技能包溯源验证',
        channel: 'xiaohongshu',
        adapterMode: 'manual_export',
        contentFormat: 'xiaohongshu',
        targetAudience: '效率工具用户',
        brief: '验证 references 与 templates 自动注入并记入溯源，scripts 被排除。',
        selectedSkillKeys: [
          'positioning.goal_breakdown',
          'content.xiaohongshu_note',
          importedSkillKey,
          'growth.channel_pacing',
        ],
        budgetUnits: 1,
      },
    });
    assert.equal(campRes.statusCode, 201);
    const campId = campRes.json().campaign.id as string;

    const genRes = await app.inject({
      method: 'POST',
      url: `/api/enterprises/${entId}/campaigns/${campId}/generate`,
      headers: { cookie: ownerCookie },
      payload: { providerId, asyncQueue: false },
    });
    assert.equal(genRes.statusCode, 200);
    const copyStep = genRes
      .json()
      .campaign.executionTraceJson.steps.find((s: { stepKey: string }) => s.stepKey === 'copy');
    assert.ok(copyStep);

    const xhsTrace = copyStep.skills.find((s: { skillKey: string }) => s.skillKey === 'content.xiaohongshu_note');
    assert.ok(xhsTrace.loadedFiles?.includes('references/examples.md'));
    assert.ok(xhsTrace.loadedFiles?.includes('templates/note-template.md'));

    const customTrace = copyStep.skills.find((s: { skillKey: string }) => s.skillKey === importedSkillKey);
    assert.ok(customTrace.loadedFiles?.includes('references/examples.md'));
    assert.ok(customTrace.loadedFiles?.includes('templates/post.md'));
    assert.ok(!customTrace.loadedFiles?.some((p: string) => p.startsWith('scripts/')));

    // Delete single attachment and verify
    const delFile = await app.inject({
      method: 'DELETE',
      url: `/api/enterprises/${entId}/skills/custom/${mdSkillId}/files/${refFileId}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(delFile.statusCode, 200);
  } finally {
    await app.close();
    await new Promise<void>((resolveClose) => gateway.close(() => resolveClose()));
    if (createdEntIds.length > 0) {
      await dbHandle.db.delete(auditLogs).where(inArray(auditLogs.enterpriseId, createdEntIds));
      await dbHandle.db.delete(enterprises).where(inArray(enterprises.id, createdEntIds));
    }
    if (createdUserIds.length > 0) {
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await redis.close();
    await dbHandle.close();
  }
});
