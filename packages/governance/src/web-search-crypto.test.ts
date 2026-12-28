import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveNativeSearchModel,
  selectNativeWebSearchCandidate,
} from '@dofwd-company/contracts';
import {
  decryptWebSearchSecret,
  encryptWebSearchSecret,
  maskWebSearchSecretHint,
} from './web-search-crypto.js';
import { validateWebSearchBaseUrl } from './web-search-service.js';

test('web search secret encryption round-trips, uses distinct IVs, and rejects tampering', () => {
  const secret = 'test-session-secret-for-web-search';
  const plaintext = 'tvly-dev-1234567890abcdef';
  const enc1 = encryptWebSearchSecret(plaintext, secret);
  const enc2 = encryptWebSearchSecret(plaintext, secret);

  assert.notEqual(enc1, enc2);
  assert.equal(decryptWebSearchSecret(enc1, secret), plaintext);
  assert.equal(decryptWebSearchSecret(enc2, secret), plaintext);
  assert.throws(() => decryptWebSearchSecret(enc1, 'wrong-secret'));

  const [iv, tag, data] = enc1.split(':');
  const flipped = `${iv}:${tag}:${data!.slice(0, -1)}${data!.endsWith('0') ? '1' : '0'}`;
  assert.throws(() => decryptWebSearchSecret(flipped, secret));
});

test('maskWebSearchSecretHint obscures middle characters and short secrets', () => {
  assert.equal(maskWebSearchSecretHint('tvly-1234567890abcd'), 'tvly••••abcd');
  assert.equal(maskWebSearchSecretHint('short'), '••••');
  assert.equal(maskWebSearchSecretHint(''), null);
  assert.equal(maskWebSearchSecretHint(null), null);
});

test('validateWebSearchBaseUrl enforces HTTPS and rejects local/private literal endpoints', () => {
  assert.equal(
    validateWebSearchBaseUrl('tavily', 'https://api.tavily.com/search'),
    'https://api.tavily.com/search',
  );
  assert.equal(validateWebSearchBaseUrl('mock', ''), 'https://mock.local/search');

  const blocked = [
    'http://api.tavily.com/search',
    'https://user:pass@api.tavily.com/search',
    'https://localhost/search',
    'https://127.0.0.1/search',
    'https://192.168.1.10/search',
    'https://10.0.0.2/search',
    'https://198.18.0.1/search',
    'https://service.internal/search',
    'https://[::1]/search',
  ];
  for (const url of blocked) {
    assert.throws(() => validateWebSearchBaseUrl('tavily', url), `expected reject: ${url}`);
  }
});

test('selectNativeWebSearchCandidate prefers enterprise qwen and maps media keys to chat search models', () => {
  assert.equal(resolveNativeSearchModel('qwen', 'image', 'qwen-image-3.0'), 'qwen-plus');
  assert.equal(resolveNativeSearchModel('qwen', 'video', 'wan3.0-video'), 'qwen-plus');
  assert.equal(resolveNativeSearchModel('qwen', 'chat', 'qwen-max'), 'qwen-max');
  assert.equal(resolveNativeSearchModel('gemini', 'image', 'imagen-3'), 'gemini-2.5-flash');
  assert.equal(resolveNativeSearchModel('openai', 'video', 'sora'), 'gpt-4o-mini');
  assert.equal(resolveNativeSearchModel('kimi', 'chat', 'moonshot-v1-32k'), 'moonshot-v1-32k');

  // DeepSeek and synthetic_mock are excluded
  assert.equal(
    selectNativeWebSearchCandidate([
      {
        id: 'ds-1',
        scope: 'enterprise',
        vendor: 'deepseek',
        providerKind: 'openai_compat',
        purposeScope: 'chat',
        name: 'DeepSeek',
        defaultModel: 'deepseek-chat',
        enabled: true,
        isDefault: true,
        hasApiKey: true,
      },
      {
        id: 'mock-1',
        scope: 'platform',
        vendor: 'qwen',
        providerKind: 'synthetic_mock',
        purposeScope: 'chat',
        name: 'Mock',
        defaultModel: 'mock-v1',
        enabled: true,
        isDefault: true,
        hasApiKey: false,
      },
    ]),
    null,
  );

  // Enterprise Qwen media key beats platform OpenAI chat key
  const picked = selectNativeWebSearchCandidate([
    {
      id: 'plat-openai',
      scope: 'platform',
      vendor: 'openai',
      providerKind: 'openai_compat',
      purposeScope: 'chat',
      name: 'Platform OpenAI',
      defaultModel: 'gpt-4o',
      enabled: true,
      isDefault: true,
      hasApiKey: true,
    },
    {
      id: 'ent-qwen-img',
      scope: 'enterprise',
      vendor: 'qwen',
      providerKind: 'openai_compat',
      purposeScope: 'image',
      name: 'DashScope Image',
      defaultModel: 'qwen-image-3.0',
      enabled: true,
      isDefault: false,
      hasApiKey: true,
    },
  ]);
  assert.ok(picked);
  assert.equal(picked.row.id, 'ent-qwen-img');
  assert.equal(picked.vendor, 'qwen');
  assert.equal(picked.model, 'qwen-plus');
  assert.equal(picked.scope, 'enterprise');
});
