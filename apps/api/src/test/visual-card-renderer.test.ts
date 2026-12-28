import assert from 'node:assert/strict';
import test from 'node:test';
import { VISUAL_CARD_DIMENSIONS, VISUAL_CARD_THEMES } from '@dofwd-company/contracts';
import {
  buildVisualCardSvg,
  escapeXml,
  renderVisualCardPng,
  sanitizeSvgText,
  smartTruncateText,
  wrapCjkLines,
} from '../services/visual-card-renderer.js';

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9Qz8DAwMAAQQEAHwYDA/9p0r8AAAAASUVORK5CYII=';

test('wrapCjkLines and escapeXml handle mixed CJK/ASCII safely and prevent XML injection', () => {
  const wrapped = wrapCjkLines('AIRumo 一体化会话空间：把私聊、群聊与 AI 协作放进一个专注工作台。', 12, 3);
  assert.ok(wrapped.length >= 2 && wrapped.length <= 3);
  const escaped = escapeXml(`<script>alert("x&'y")</script>`);
  assert.equal(escaped, '&lt;script&gt;alert(&quot;x&amp;&#39;y&quot;)&lt;/script&gt;');
});

test('renderVisualCardPng produces valid PNG across all 5 ratios, 4 themes & 6 layouts with embedded images', () => {
  const ratios = Object.keys(VISUAL_CARD_DIMENSIONS) as Array<keyof typeof VISUAL_CARD_DIMENSIONS>;
  for (const ratio of ratios) {
    const out = renderVisualCardPng({
      slide: {
        layout: 'cover',
        eyebrow: '效率升级',
        title: '告别 4 个窗口反复切换',
        subtitle: '私聊、群聊与 AI 在同一空间自然协作',
        footer: 'AIRumo',
      },
      theme: 'glass',
      aspectRatio: ratio,
      slideIndex: 0,
      slideTotal: 4,
      brandName: 'AIRumo',
      backgroundDataUri: TINY_PNG_DATA_URI,
    });
    assert.equal(out.width, VISUAL_CARD_DIMENSIONS[ratio].width);
    assert.equal(out.height, VISUAL_CARD_DIMENSIONS[ratio].height);
    assert.ok(out.buffer.length > 5000);
    // PNG magic header
    assert.deepEqual([...out.buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // Verify IHDR width/height match expected exact HD dimensions
    assert.equal(out.buffer.readUInt32BE(16), out.width);
    assert.equal(out.buffer.readUInt32BE(20), out.height);
  }

  for (const theme of VISUAL_CARD_THEMES) {
    const { svg } = buildVisualCardSvg({
      slide: {
        layout: 'comparison',
        title: '旧做法 <vs> 新体验',
        leftTitle: '过去',
        leftItems: ['消息散落在群聊里', '资料反复复制粘贴'],
        rightTitle: '现在',
        rightItems: ['统一工作台可追溯', 'AI 员工直读证据'],
      },
      theme,
      aspectRatio: '3:4',
      slideIndex: 1,
      slideTotal: 4,
      screenshotDataUri: TINY_PNG_DATA_URI,
    });
    assert.ok(svg.includes('旧做法 &lt;vs&gt; 新体验'));
  }

  const shotCard = renderVisualCardPng({
    slide: {
      layout: 'screenshot_showcase',
      eyebrow: '真实界面',
      title: '一屏看懂协作上下文',
    },
    theme: 'dark_tech',
    aspectRatio: '16:9',
    slideIndex: 2,
    slideTotal: 4,
    screenshotDataUri: TINY_PNG_DATA_URI,
  });
  assert.ok(shotCard.buffer.length > 5000);

  const ctaCard = renderVisualCardPng({
    slide: {
      layout: 'cta',
      title: '现在开始轻量体验',
      subtitle: '桌面端与 Web 端开箱即用',
      bullets: ['免费体验'],
    },
    theme: 'swiss',
    aspectRatio: '3:4',
    slideIndex: 3,
    slideTotal: 4,
  });
  assert.ok(ctaCard.buffer.length > 5000);
});

test('renderVisualCardPng embeds dual-slot brand logo with dark fallback badge and all 3 font styles across all 4 themes', () => {
  const DARK_LOGO_DATA_URI =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQzwAEjFAMAAJ/Agb8d1G3AAAAAElFTkSuQmCC';

  const fontStyles = ['modern_sans', 'editorial_serif', 'tech_mono'] as const;
  const expectedFontMarker = {
    modern_sans: 'PingFang SC, Hiragino Sans GB, Noto Sans CJK SC, sans-serif',
    editorial_serif: 'Songti SC, STSong, Noto Serif CJK SC, Georgia, serif',
    tech_mono: 'PingFang SC, SF Mono, Menlo, monospace',
  } as const;

  for (const theme of VISUAL_CARD_THEMES) {
    for (const fontStyle of fontStyles) {
      const opts = {
        slide: {
          layout: 'cover' as const,
          eyebrow: '品牌升级',
          title: '统一品牌视觉语言',
          subtitle: '主 Logo 与反白 Logo 自适应清晰呈现',
          footer: '向右滑看详情',
        },
        theme,
        aspectRatio: '3:4' as const,
        slideIndex: 0,
        slideTotal: 4,
        brandName: 'AIRumo',
        brandAccent: '#2563eb',
        brandLogoDataUri: TINY_PNG_DATA_URI,
        fontStyle,
      };
      const { svg } = buildVisualCardSvg(opts);
      assert.ok(svg.includes(expectedFontMarker[fontStyle]), `font stack missing for ${fontStyle}`);
      assert.ok(svg.includes(TINY_PNG_DATA_URI), `logo missing for ${theme}`);
      if (theme === 'dark_tech') {
        assert.ok(svg.includes('data-role="logo-light-badge"'), 'dark theme must draw light badge backing when only primary logo exists');
        assert.ok(svg.includes('rgba(255,255,255,0.92)'));
      } else {
        assert.ok(!svg.includes('data-role="logo-light-badge"'));
      }

      const rendered = renderVisualCardPng(opts);
      assert.equal(rendered.width, VISUAL_CARD_DIMENSIONS['3:4'].width);
      assert.equal(rendered.height, VISUAL_CARD_DIMENSIONS['3:4'].height);
      assert.deepEqual([...rendered.buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.ok(rendered.buffer.length > 5000);
    }
  }

  // Dark theme prefers brandLogoDarkDataUri directly without light backing badge.
  const darkPreferred = buildVisualCardSvg({
    slide: {
      layout: 'bullet_list',
      title: '深色主题优先反白 Logo',
      bullets: ['无需浅色底托', '视觉融为一体'],
    },
    theme: 'dark_tech',
    aspectRatio: '3:4',
    slideIndex: 1,
    slideTotal: 3,
    brandName: 'AIRumo',
    brandLogoDataUri: TINY_PNG_DATA_URI,
    brandLogoDarkDataUri: DARK_LOGO_DATA_URI,
    fontStyle: 'tech_mono',
  });
  assert.ok(darkPreferred.svg.includes(DARK_LOGO_DATA_URI));
  assert.ok(!darkPreferred.svg.includes('data-role="logo-light-badge"'));
  assert.ok(!darkPreferred.svg.includes(TINY_PNG_DATA_URI));
});

test('smartTruncateText preserves punctuation and ASCII word boundaries and CTA pill fits up to 20 chars', () => {
  assert.equal(smartTruncateText('免费下载桌面端 · 体验 Web 端', 14), '免费下载桌面端');
  assert.equal(smartTruncateText('免费下载桌面端 · 体验 Web 端', 20), '免费下载桌面端 · 体验 Web 端');
  assert.equal(smartTruncateText('体验 Web 端', 4), '体验');
  assert.equal(smartTruncateText('在一个 AI Agent 协同工作台里实现高效协作', 10), '在一个 AI');
  assert.equal(smartTruncateText('在一个 AI Agent 协同工作台里实现高效协作', 12), '在一个 AI Agent');
  assert.equal(smartTruncateText('第一句核心价值。第二句补充说明非常长', 12), '第一句核心价值。');
  assert.equal(smartTruncateText('告别反复切换窗口，效率立刻翻倍', 11), '告别反复切换窗口');
  assert.equal(smartTruncateText('   短标题   ', 20), '短标题');
  assert.equal(smartTruncateText('   ', 10), '');

  const longCta = '免费下载桌面端 · 体验 Web 端';
  const { svg, width } = buildVisualCardSvg({
    slide: {
      layout: 'cta',
      title: '现在开始轻量体验',
      subtitle: '桌面端与 Web 端开箱即用',
      bullets: [longCta],
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 3,
    slideTotal: 4,
  });
  assert.ok(svg.includes(longCta), 'CTA pill must preserve full text up to 20 chars without clipping');
  const pillMatch = /data-role="cta-pill" x="(\d+)" y="\d+" width="(\d+)"/.exec(svg);
  assert.ok(pillMatch, 'CTA pill rect must be rendered');
  const pillX = Number(pillMatch[1]);
  const pillW = Number(pillMatch[2]);
  assert.ok(pillW > 400 && pillX >= 68 && pillX + pillW <= width - 68, `CTA pill overflowed canvas: x=${pillX}, w=${pillW}, width=${width}`);

  const rendered = renderVisualCardPng({
    slide: {
      layout: 'cta',
      title: '现在开始轻量体验',
      subtitle: '桌面端与 Web 端开箱即用',
      bullets: ['一键开启全链路智能协作体验与自动分发功能超长文案'],
    },
    theme: 'dark_tech',
    aspectRatio: '1:1',
    slideIndex: 0,
    slideTotal: 1,
  });
  assert.ok(rendered.buffer.length > 5000);
});

test('REQ-046 Phase 1: sanitizeSvgText strips tofu-box emojis and bullet_list avoids aggressive truncation', () => {
  const cleaned = sanitizeSvgText('1️⃣ 群聊里直接艾特 AI\n2️⃣ ✅ 无需切窗口 🔥\n3️⃣ 👉 查看证据编号');
  assert.equal(cleaned, '1. 群聊里直接艾特 AI\n2. ✓ 无需切窗口\n3. → 查看证据编号');
  assert.equal(/\p{Extended_Pictographic}|\u20E3|\uFE0F/u.test(cleaned), false);

  const longBullet =
    '过去在群里聊完需求还要反复复制粘贴到多个 AI 网页，现在同一个工作台内直接关联背景资料与有效证据，减少上下文丢失。';
  const { svg } = buildVisualCardSvg({
    slide: {
      layout: 'bullet_list',
      title: '1️⃣ 3 个可直接感知的改善',
      bullets: [
        `1️⃣ ${longBullet}`,
        '2️⃣ ✅ 全流程自动引用 L2 有效证据编号，避免夸大与口径不一致。',
        '3️⃣ 🔥 卡片与短视频脚本同源生成，输出格式清晰可追溯。',
      ],
    },
    theme: 'glass',
    aspectRatio: '3:4',
    slideIndex: 2,
    slideTotal: 4,
    brandName: 'AIRumo',
  });
  assert.equal(/\p{Extended_Pictographic}|\u20E3|\uFE0F/u.test(svg), false);
  assert.ok(svg.includes('1. 3 个可直接感知的改善'));
  assert.ok(svg.includes('减少上下文丢失。'), '3-item bullet_list should render full sentence without chopping');

  const png = renderVisualCardPng({
    slide: {
      layout: 'bullet_list',
      title: '1️⃣ 3 个可直接感知的改善',
      bullets: [
        `1️⃣ ${longBullet}`,
        '2️⃣ ✅ 全流程自动引用 L2 有效证据编号。',
        '3️⃣ 🔥 输出格式清晰可追溯。',
      ],
    },
    theme: 'dark_tech',
    aspectRatio: '3:4',
    slideIndex: 2,
    slideTotal: 4,
  });
  assert.ok(png.buffer.length > 5000);
});
