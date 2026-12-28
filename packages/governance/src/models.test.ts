import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeModelDefaults,
  deriveModelCapabilities,
  listConnectionCandidateModels,
  normalizeModelDefaultMode,
  resolveVendorBaseUrl,
  type ModelDefaultCandidate,
} from '@dofwd-company/contracts';

test('deriveModelCapabilities separates image-only, video-only, and audio-only entries and identifies reasoning/vision', () => {
  const imageCap = deriveModelCapabilities({
    vendor: 'openai',
    model: 'gpt-image-2.6-flare',
    purposeScope: 'image',
  });
  assert.deepEqual(imageCap, {
    chat: false,
    reasoning: false,
    vision: false,
    image: true,
    video: false,
    audio: false,
    imageOnly: true,
    audioOnly: false,
    mediaOnly: true,
  });

  const videoCap = deriveModelCapabilities({
    vendor: 'minimax',
    model: 'MiniMax-Hailuo-2.3',
    purposeScope: 'video',
  });
  assert.deepEqual(videoCap, {
    chat: false,
    reasoning: false,
    vision: false,
    image: false,
    video: true,
    audio: false,
    imageOnly: false,
    audioOnly: false,
    mediaOnly: true,
  });

  const audioSamples: Array<[Parameters<typeof deriveModelCapabilities>[0]['vendor'], string]> = [
    ['qwen', 'cosyvoice-v2'],
    ['qwen', 'paraformer-v2'],
    ['openai', 'gpt-4o-mini-tts'],
    ['openai', 'whisper-1'],
    ['minimax', 'speech-02-hd'],
    ['custom', 'tts-enterprise-v1'],
    ['synthetic_mock', 'mock-audio-v1'],
  ];
  for (const [vendor, model] of audioSamples) {
    const cap = deriveModelCapabilities({ vendor, model, purposeScope: 'chat' });
    assert.deepEqual(
      cap,
      {
        chat: false,
        reasoning: false,
        vision: false,
        image: false,
        video: false,
        audio: true,
        imageOnly: false,
        audioOnly: true,
        mediaOnly: true,
      },
      `expected audio-only classification for ${vendor}/${model}`,
    );
  }

  const mockVideoByPrefix = deriveModelCapabilities({
    vendor: 'synthetic_mock',
    model: 'mock-video-v1',
    purposeScope: 'chat',
  });
  assert.equal(mockVideoByPrefix.video, true);
  assert.equal(mockVideoByPrefix.mediaOnly, true);
  assert.equal(mockVideoByPrefix.chat, false);

  const mockImgByPrefix = deriveModelCapabilities({
    vendor: 'synthetic_mock',
    model: 'mock-image-v1',
    purposeScope: 'chat',
  });
  assert.equal(mockImgByPrefix.imageOnly, true);
  assert.equal(mockImgByPrefix.mediaOnly, true);
  assert.equal(mockImgByPrefix.chat, false);

  const deepseekFlash = deriveModelCapabilities({
    vendor: 'deepseek',
    model: 'deepseek-flash',
    reasoningMode: 'auto',
  });
  assert.equal(deepseekFlash.chat, true);
  assert.equal(deepseekFlash.reasoning, true);
  assert.equal(deepseekFlash.vision, true);
  assert.equal(deepseekFlash.mediaOnly, false);

  for (const model of ['qwen-image-3.0-pro', 'wan2.6-t2i', 'wan2.7-image', 'wanx2.1-imageedit', 'flux-schnell', 'wanx-v1']) {
    const cap = deriveModelCapabilities({ vendor: 'qwen', model, purposeScope: 'chat' });
    assert.deepEqual(cap, {
      chat: false,
      reasoning: false,
      vision: false,
      image: true,
      video: false,
      audio: false,
      imageOnly: true,
      audioOnly: false,
      mediaOnly: true,
    }, `expected qwen image model classification for ${model}`);
  }

  for (const model of ['wan2.6-t2v', 'wan2.1-t2v-plus', 'happywan', 'happywan-prime', 'wan3.0-video']) {
    const cap = deriveModelCapabilities({ vendor: 'qwen', model, purposeScope: 'chat' });
    assert.deepEqual(cap, {
      chat: false,
      reasoning: false,
      vision: false,
      image: false,
      video: true,
      audio: false,
      imageOnly: false,
      audioOnly: false,
      mediaOnly: true,
    }, `expected qwen video model classification for ${model}`);
  }

  const deepseekText = deriveModelCapabilities({
    vendor: 'deepseek',
    model: 'deepseek-chat',
    reasoningMode: 'auto',
  });
  assert.equal(deepseekText.chat, true);
  assert.equal(deepseekText.reasoning, true);
  assert.equal(deepseekText.vision, false);
  assert.equal(deepseekText.video, false);

  const forcedNone = deriveModelCapabilities({
    vendor: 'openai',
    model: 'gpt-5',
    reasoningMode: 'none',
  });
  assert.equal(forcedNone.reasoning, false);
  assert.equal(forcedNone.vision, true);

  const qwenVision = deriveModelCapabilities({
    vendor: 'qwen',
    model: 'qwen-vl-max',
    reasoningMode: 'auto',
  });
  assert.equal(qwenVision.vision, true);

  assert.equal(resolveVendorBaseUrl('qwen', 'cn'), 'https://dashscope.aliyuncs.com/compatible-mode/v1');
  assert.equal(resolveVendorBaseUrl('qwen', 'intl'), 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
  assert.equal(resolveVendorBaseUrl('synthetic_mock', 'default'), '');
});

test('computeModelDefaults resolves 5-purpose inheritance, personal preference, and flags invalid choices without fallback', () => {
  const platformChat: ModelDefaultCandidate = {
    id: 'plat-chat',
    scope: 'platform',
    enabled: true,
    isDefault: true,
    isImageDefault: false,
    isVideoDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'openai', model: 'gpt-4o', reasoningMode: 'auto' }),
  };
  const platformImg: ModelDefaultCandidate = {
    id: 'plat-img',
    scope: 'platform',
    enabled: true,
    isDefault: false,
    isImageDefault: true,
    isVideoDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'openai', model: 'gpt-image-2.6-flare', purposeScope: 'image' }),
  };
  const platformVideo: ModelDefaultCandidate = {
    id: 'plat-video',
    scope: 'platform',
    enabled: true,
    isDefault: false,
    isImageDefault: false,
    isVideoDefault: true,
    capabilities: deriveModelCapabilities({ vendor: 'minimax', model: 'MiniMax-Hailuo-2.3', purposeScope: 'video' }),
  };
  const personalChat: ModelDefaultCandidate = {
    id: 'pers-chat',
    scope: 'personal',
    enabled: true,
    isDefault: false,
    isImageDefault: false,
    isVideoDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'deepseek', model: 'deepseek-reasoner', reasoningMode: 'always' }),
  };
  const personalVideo: ModelDefaultCandidate = {
    id: 'pers-video',
    scope: 'personal',
    enabled: true,
    isDefault: false,
    isImageDefault: false,
    isVideoDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'synthetic_mock', model: 'mock-video-v1', purposeScope: 'video' }),
  };

  const inheritedOnly = computeModelDefaults([
    platformChat,
    platformImg,
    platformVideo,
    personalChat,
    personalVideo,
  ]);
  assert.equal(inheritedOnly.mode, 'platform');
  assert.equal(inheritedOnly.effective.chat, 'plat-chat');
  assert.equal(inheritedOnly.effective.vision, 'plat-chat');
  assert.equal(inheritedOnly.effective.image, 'plat-img');
  assert.equal(inheritedOnly.effective.video, 'plat-video');
  assert.equal(inheritedOnly.inherited.video, 'plat-video');
  assert.equal(inheritedOnly.personal.chat, 'pers-chat');
  assert.equal(inheritedOnly.personal.vision, null);
  assert.equal(inheritedOnly.personal.video, 'pers-video');
  assert.deepEqual(inheritedOnly.invalidPurposes, []);

  // Disabling explicitly chosen personal chat & video must report both invalid rather than switching to platform.
  const disabledPersonalChat: ModelDefaultCandidate = { ...personalChat, enabled: false };
  const disabledPersonalVideo: ModelDefaultCandidate = { ...personalVideo, enabled: false };
  const afterDisable = computeModelDefaults(
    [platformChat, platformImg, platformVideo, disabledPersonalChat, disabledPersonalVideo],
    {
      mode: 'custom',
      version: 2,
      choices: { chat: 'pers-chat', reasoning: null, vision: null, image: null, video: 'pers-video' },
    },
  );
  assert.equal(afterDisable.effective.chat, null);
  assert.equal(afterDisable.effective.video, null);
  assert.deepEqual(afterDisable.invalidPurposes, ['chat', 'video']);
  assert.equal(afterDisable.effective.vision, 'plat-chat');

  // Media-only items cannot appear in chat candidates.
  assert.equal(inheritedOnly.candidates.chat.includes('plat-img'), false);
  assert.equal(inheritedOnly.candidates.chat.includes('plat-video'), false);
  assert.equal(inheritedOnly.candidates.image.includes('plat-img'), true);
  assert.equal(inheritedOnly.candidates.video.includes('plat-video'), true);
  assert.equal(inheritedOnly.candidates.video.includes('pers-video'), true);
});

test('REQ-027 computeModelDefaults resolves 6-purpose company pool, legacy personal mode mapping, and no-fallback guard', () => {
  assert.equal(normalizeModelDefaultMode('personal'), 'enterprise');
  assert.equal(normalizeModelDefaultMode('enterprise'), 'enterprise');
  assert.equal(normalizeModelDefaultMode('custom'), 'custom');
  assert.equal(normalizeModelDefaultMode('platform'), 'platform');
  assert.equal(normalizeModelDefaultMode(undefined), 'platform');

  const platChat: ModelDefaultCandidate = {
    id: 'plat-chat',
    scope: 'platform',
    enabled: true,
    isDefault: true,
    isImageDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'openai', model: 'gpt-4o', reasoningMode: 'auto' }),
  };
  const entChat: ModelDefaultCandidate = {
    id: 'ent-chat',
    scope: 'enterprise',
    enabled: true,
    isDefault: true,
    isImageDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'deepseek', model: 'deepseek-chat', reasoningMode: 'auto' }),
  };
  const entAudio: ModelDefaultCandidate = {
    id: 'ent-audio',
    scope: 'enterprise',
    enabled: true,
    isDefault: false,
    isImageDefault: false,
    isAudioDefault: true,
    capabilities: deriveModelCapabilities({ vendor: 'qwen', model: 'cosyvoice-v2', purposeScope: 'audio' }),
  };
  const platAudio: ModelDefaultCandidate = {
    id: 'plat-audio',
    scope: 'platform',
    enabled: true,
    isDefault: false,
    isImageDefault: false,
    isAudioDefault: true,
    capabilities: deriveModelCapabilities({ vendor: 'openai', model: 'gpt-4o-mini-tts', purposeScope: 'audio' }),
  };

  // Without saved choices, company pool overrides platform defaults per purpose.
  const auto = computeModelDefaults([platChat, entChat, platAudio, entAudio]);
  assert.equal(auto.enterprise.chat, 'ent-chat');
  assert.equal(auto.enterprise.audio, 'ent-audio');
  assert.equal(auto.inherited.audio, 'plat-audio');
  assert.equal(auto.effective.chat, 'ent-chat');
  assert.equal(auto.effective.audio, 'ent-audio');
  assert.equal(auto.candidates.chat.includes('ent-audio'), false);
  assert.equal(auto.candidates.reasoning.includes('ent-audio'), false);

  // Disabled pinned enterprise audio & chat surface invalidPurposes with zero fallback.
  const disabledAudio = computeModelDefaults(
    [platChat, { ...entChat, enabled: false }, platAudio, { ...entAudio, enabled: false }],
    {
      mode: 'personal', // legacy value mapped to 'enterprise'
      version: 3,
      choices: {
        chat: 'ent-chat',
        reasoning: null,
        vision: null,
        image: null,
        video: null,
        audio: 'ent-audio',
      },
    },
  );
  assert.equal(disabledAudio.mode, 'enterprise');
  assert.equal(disabledAudio.effective.chat, null);
  assert.equal(disabledAudio.effective.audio, null);
  assert.deepEqual(disabledAudio.invalidPurposes, ['chat', 'audio']);
});

test('REQ-057 computeModelDefaults honors isReasoningDefault / isVisionDefault and listConnectionCandidateModels filters by purpose', () => {
  const platChat: ModelDefaultCandidate = {
    id: 'plat-chat',
    scope: 'platform',
    enabled: true,
    isDefault: true,
    isReasoningDefault: false,
    isVisionDefault: false,
    isImageDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'deepseek', model: 'deepseek-flash', reasoningMode: 'auto' }),
  };
  const platReason: ModelDefaultCandidate = {
    id: 'plat-reason',
    scope: 'platform',
    enabled: true,
    isDefault: false,
    isReasoningDefault: true,
    isVisionDefault: false,
    isImageDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'deepseek', model: 'deepseek-reasoner', reasoningMode: 'always' }),
  };
  const platVision: ModelDefaultCandidate = {
    id: 'plat-vision',
    scope: 'platform',
    enabled: true,
    isDefault: false,
    isReasoningDefault: false,
    isVisionDefault: true,
    isImageDefault: false,
    capabilities: deriveModelCapabilities({ vendor: 'qwen', model: 'qwen-vl-max', reasoningMode: 'auto' }),
  };

  const resolved = computeModelDefaults([platChat, platReason, platVision]);
  assert.equal(resolved.inherited.chat, 'plat-chat');
  assert.equal(resolved.inherited.reasoning, 'plat-reason');
  assert.equal(resolved.inherited.vision, 'plat-vision');

  const withoutDedicated = computeModelDefaults([platChat]);
  assert.equal(withoutDedicated.inherited.reasoning, 'plat-chat');
  assert.equal(withoutDedicated.inherited.vision, 'plat-chat');

  const qwenImages = listConnectionCandidateModels('qwen', ['qwen-plus', 'qwen-image-extra'], ['qwen-image-3.0-pro'], 'image');
  assert.equal(qwenImages.includes('qwen-image-3.0-pro'), true);
  assert.equal(qwenImages.includes('qwen-image-extra'), true);
  assert.equal(qwenImages.includes('qwen-plus'), false);

  const qwenChat = listConnectionCandidateModels('qwen', ['qwen-new-chat', 'wan2.6-t2v'], [], 'chat');
  assert.equal(qwenChat.includes('qwen-new-chat'), true);
  assert.equal(qwenChat.includes('qwen-plus'), true);
  assert.equal(qwenChat.includes('wan2.6-t2v'), false);

  const customReasoning = listConnectionCandidateModels('custom', ['my-corp-llm-v1', 'tts-1'], [], 'reasoning');
  assert.equal(customReasoning.includes('my-corp-llm-v1'), true);
  assert.equal(customReasoning.includes('tts-1'), false);

  // DashScope regex fallback & authoritative discoveredModelCaps precedence
  assert.equal(deriveModelCapabilities({ vendor: 'qwen', model: 'happyhorse-1.1-t2v' }).video, true);
  assert.equal(deriveModelCapabilities({ vendor: 'qwen', model: 'qwen-audio-3.1-tts-plus' }).audio, true);
  assert.equal(deriveModelCapabilities({ vendor: 'qwen', model: 'qwen4-max' }).vision, true);
  assert.equal(deriveModelCapabilities({ vendor: 'qwen', model: 'qwen4-max' }).reasoning, true);
  assert.equal(deriveModelCapabilities({ vendor: 'qwen', model: 'vidu/vidu-i2.5-fos_reference2image' }).image, true);

  const byAuthCaps = listConnectionCandidateModels(
    'qwen',
    ['mystery-video-gen', 'mystery-chat-only'],
    [],
    'video',
    {
      'mystery-video-gen': ['video'],
      'mystery-chat-only': ['chat'],
    },
  );
  assert.equal(byAuthCaps.includes('mystery-video-gen'), true);
  assert.equal(byAuthCaps.includes('mystery-chat-only'), false);
});
