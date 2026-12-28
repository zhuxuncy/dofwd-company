export const SANDBOX_WIDGET_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

export const SANDBOX_WIDGET_MSG_TYPE = 'dofwd-smart-widget-height';

/**
 * Extracts a friendly widget title from `<!-- title: ... -->` or `<title>...</title>`.
 */
export function extractWidgetTitle(rawHtml: string, fallback = '交互看板预览'): string {
  const commentMatch = rawHtml.match(/<!--\s*title\s*:\s*([^-\n>]+?)\s*-->/i);
  if (commentMatch?.[1]?.trim()) return commentMatch[1].trim().slice(0, 64);
  const titleMatch = rawHtml.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch?.[1]?.trim()) return titleMatch[1].trim().slice(0, 64);
  return fallback;
}

/**
 * Wraps AI-generated HTML fragments or full documents with a strict offline CSP
 * (`default-src 'none'`, zero external network access, zero cookies/same-origin access)
 * and a tiny ResizeObserver snippet that posts content height back to the parent.
 */
export function buildSandboxedHtmlDoc(rawHtml: string, widgetId: string): string {
  const safeIdJson = JSON.stringify(String(widgetId).replace(/[^a-zA-Z0-9_-]/g, ''));
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_WIDGET_CSP}">`;
  const baseStyle = `<style id="dofwd-widget-base">
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 14px;
    line-height: 1.5;
    color: #18181b;
    background: #ffffff;
  }
  body { padding: 14px; }
  button, input, select, textarea { font-family: inherit; }
</style>`;

  const resizeScript = `<script>
(function () {
  var id = ${safeIdJson};
  var msgType = ${JSON.stringify(SANDBOX_WIDGET_MSG_TYPE)};
  var last = 0;
  function report() {
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    if (h > 0 && Math.abs(h - last) >= 4) {
      last = h;
      try {
        window.parent.postMessage({ type: msgType, widgetId: id, height: h }, '*');
      } catch (_e) {}
    }
  }
  window.addEventListener('load', report);
  window.addEventListener('resize', report);
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(report);
    if (document.body) ro.observe(document.body);
    if (document.documentElement) ro.observe(document.documentElement);
  }
  setTimeout(report, 60);
  setTimeout(report, 260);
})();
</script>`;

  const trimmed = rawHtml.trim();
  const hasHtmlTag = /<html[\s>]/i.test(trimmed);
  if (hasHtmlTag) {
    let doc = trimmed;
    if (/<head[\s>]/i.test(doc)) {
      doc = doc.replace(/<head[^>]*>/i, (m) => `${m}\n${cspMeta}\n${baseStyle}`);
    } else {
      doc = doc.replace(/<html[^>]*>/i, (m) => `${m}\n<head><meta charset="utf-8">${cspMeta}${baseStyle}</head>`);
    }
    if (/<\/body>/i.test(doc)) {
      doc = doc.replace(/<\/body>/i, `${resizeScript}\n</body>`);
    } else {
      doc = `${doc}\n${resizeScript}`;
    }
    return doc;
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${cspMeta}
${baseStyle}
</head>
<body>
${trimmed}
${resizeScript}
</body>
</html>`;
}
