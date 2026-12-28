import { DomainError } from '@dofwd-company/contracts';

export interface ParsedChannelSnapshotInput {
  snapshotDate: string;
  followers: number;
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
}

export interface ParsedChannelContentInput {
  externalContentId: string;
  title: string;
  contentUrl: string | null;
  publishedAt: string | null;
  views: number;
  likes: number;
  bookmarks: number;
  comments: number;
  shares: number;
  clicks: number;
}

const MAX_CSV_ROWS = 500;

type CanonicalField =
  | 'snapshotDate'
  | 'followers'
  | 'views'
  | 'likes'
  | 'bookmarks'
  | 'comments'
  | 'shares'
  | 'clicks'
  | 'externalContentId'
  | 'title'
  | 'contentUrl'
  | 'publishedAt';

const HEADER_ALIASES: Record<string, CanonicalField> = {
  // snapshotDate
  日期: 'snapshotDate',
  统计日期: 'snapshotDate',
  date: 'snapshotDate',
  snapshot_date: 'snapshotDate',
  snapshotdate: 'snapshotDate',
  // followers
  粉丝: 'followers',
  粉丝数: 'followers',
  总粉丝: 'followers',
  followers: 'followers',
  // views
  阅读: 'views',
  阅读量: 'views',
  曝光: 'views',
  曝光量: 'views',
  播放: 'views',
  播放量: 'views',
  views: 'views',
  impressions: 'views',
  // likes
  点赞: 'likes',
  点赞数: 'likes',
  likes: 'likes',
  // bookmarks
  收藏: 'bookmarks',
  收藏数: 'bookmarks',
  bookmarks: 'bookmarks',
  saves: 'bookmarks',
  // comments
  评论: 'comments',
  评论数: 'comments',
  comments: 'comments',
  // shares
  分享: 'shares',
  分享数: 'shares',
  转发: 'shares',
  转发数: 'shares',
  shares: 'shares',
  reposts: 'shares',
  // clicks
  点击: 'clicks',
  点击数: 'clicks',
  导流: 'clicks',
  导流点击: 'clicks',
  clicks: 'clicks',
  // content fields
  作品id: 'externalContentId',
  笔记id: 'externalContentId',
  内容id: 'externalContentId',
  external_id: 'externalContentId',
  external_content_id: 'externalContentId',
  content_id: 'externalContentId',
  post_id: 'externalContentId',
  标题: 'title',
  作品标题: 'title',
  笔记标题: 'title',
  title: 'title',
  链接: 'contentUrl',
  作品链接: 'contentUrl',
  url: 'contentUrl',
  content_url: 'contentUrl',
  发布时间: 'publishedAt',
  published_at: 'publishedAt',
  publishedat: 'publishedAt',
};

function parseCsvMatrix(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
      if (text[i + 1] === '\n') i += 1;
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (inQuotes) {
    throw new DomainError('VALIDATION_ERROR', 'CSV 引号未闭合，请检查导出文件格式', {
      operation: 'channel.csv.parse',
      field: 'csvText',
    });
  }

  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function parseMetricInt(raw: string | undefined, lineNo: number, label: string): number {
  if (!raw) return 0;
  const normalized = raw.replace(/[,，\s]/g, '');
  if (!normalized) return 0;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
    throw new DomainError('VALIDATION_ERROR', `第 ${lineNo} 行「${label}」必须为非负整数`, {
      operation: 'channel.csv.parse',
      field: label,
    });
  }
  return Math.min(parsed, 1_000_000_000);
}

function normalizeDateString(raw: string, lineNo: number): string {
  const cleaned = raw.trim().replace(/\//g, '-');
  const match = cleaned.match(/^(\d{4}-\d{1,2}-\d{1,2})/);
  if (!match) {
    throw new DomainError('VALIDATION_ERROR', `第 ${lineNo} 行日期格式无效（需要 YYYY-MM-DD）：${raw}`, {
      operation: 'channel.csv.parse',
      field: 'snapshotDate',
    });
  }
  const [y, m, d] = match[1]!.split('-');
  return `${y}-${m!.padStart(2, '0')}-${d!.padStart(2, '0')}`;
}

function sanitizeOptionalUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function resolveHeaderMap(row: readonly string[]): Map<CanonicalField, number> | null {
  const fieldIndexes = new Map<CanonicalField, number>();
  let matchedCount = 0;
  let nonEmptyCount = 0;

  row.forEach((rawHeader, idx) => {
    const trimmed = rawHeader.trim();
    if (!trimmed) return;
    nonEmptyCount += 1;
    const key = trimmed.toLowerCase().replace(/\s+/g, '');
    const mapped = HEADER_ALIASES[key] ?? HEADER_ALIASES[trimmed.toLowerCase()];
    if (mapped) {
      matchedCount += 1;
      if (!fieldIndexes.has(mapped)) {
        fieldIndexes.set(mapped, idx);
      }
    }
  });

  const hasIdentity =
    fieldIndexes.has('snapshotDate') ||
    fieldIndexes.has('title') ||
    fieldIndexes.has('externalContentId');
  // Require at least 2 recognized columns (or all non-empty cells) so data rows never masquerade as headers.
  if (!hasIdentity || matchedCount < 2 || matchedCount < Math.ceil(nonEmptyCount * 0.6)) {
    return null;
  }
  return fieldIndexes;
}

/**
 * Parses bilingual creator-platform CSV exports (RFC4180 + UTF-8 BOM safe)
 * into normalized snapshot rows and content rows. Supports both single-table
 * CSVs and combined multi-section CSVs (snapshots section + contents section).
 */
export function parseChannelCsv(csvText: string): {
  snapshots: ParsedChannelSnapshotInput[];
  contents: ParsedChannelContentInput[];
} {
  const matrix = parseCsvMatrix(csvText);
  if (matrix.length < 2) {
    throw new DomainError('VALIDATION_ERROR', 'CSV 至少需要包含表头与 1 行数据', {
      operation: 'channel.csv.parse',
      field: 'csvText',
    });
  }

  let fieldIndexes = resolveHeaderMap(matrix[0]!);
  if (!fieldIndexes) {
    throw new DomainError(
      'VALIDATION_ERROR',
      'CSV 表头未识别到有效列（需包含 日期/date 或 标题/title、作品ID/external_content_id）',
      { operation: 'channel.csv.parse', field: 'csvText' },
    );
  }

  const dataRows = matrix.slice(1);
  if (dataRows.length > MAX_CSV_ROWS) {
    throw new DomainError('VALIDATION_ERROR', `单次最多导入 ${MAX_CSV_ROWS} 行 CSV 数据`, {
      operation: 'channel.csv.parse',
      field: 'csvText',
    });
  }

  const snapshots: ParsedChannelSnapshotInput[] = [];
  const contents: ParsedChannelContentInput[] = [];

  dataRows.forEach((cols, i) => {
    const nextHeader = resolveHeaderMap(cols);
    if (nextHeader) {
      fieldIndexes = nextHeader;
      return;
    }

    const lineNo = i + 2;
    const activeHeaders = fieldIndexes!;
    const get = (field: CanonicalField): string => {
      const idx = activeHeaders.get(field);
      return idx !== undefined ? (cols[idx] ?? '').trim() : '';
    };

    const rawDate = get('snapshotDate');
    const rawExtId = get('externalContentId');
    const rawTitle = get('title');

    const views = parseMetricInt(get('views'), lineNo, 'views');
    const likes = parseMetricInt(get('likes'), lineNo, 'likes');
    const bookmarks = parseMetricInt(get('bookmarks'), lineNo, 'bookmarks');
    const comments = parseMetricInt(get('comments'), lineNo, 'comments');
    const shares = parseMetricInt(get('shares'), lineNo, 'shares');
    const clicks = parseMetricInt(get('clicks'), lineNo, 'clicks');

    const hasContentIdentity = Boolean(rawTitle || rawExtId);
    if (hasContentIdentity) {
      const externalContentId =
        rawExtId ||
        `csv-${rawTitle.slice(0, 40).replace(/\s+/g, '-')}-${rawDate || String(lineNo)}`;
      contents.push({
        externalContentId: externalContentId.slice(0, 160),
        title: (rawTitle || rawExtId).slice(0, 240),
        contentUrl: sanitizeOptionalUrl(get('contentUrl')),
        publishedAt: get('publishedAt') || (rawDate ? `${normalizeDateString(rawDate, lineNo)}T00:00:00.000Z` : null),
        views,
        likes,
        bookmarks,
        comments,
        shares,
        clicks,
      });
    } else if (rawDate) {
      snapshots.push({
        snapshotDate: normalizeDateString(rawDate, lineNo),
        followers: parseMetricInt(get('followers'), lineNo, 'followers'),
        views,
        likes,
        bookmarks,
        comments,
        shares,
        clicks,
      });
    }
  });

  if (snapshots.length === 0 && contents.length === 0) {
    throw new DomainError('VALIDATION_ERROR', 'CSV 未解析出任何有效快照或作品数据', {
      operation: 'channel.csv.parse',
      field: 'csvText',
    });
  }

  return { snapshots, contents };
}
