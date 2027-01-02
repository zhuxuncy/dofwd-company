import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildCalendarCells,
  formatDateDisplay,
  formatDateValue,
  parseDateValue,
  shiftYearMonth,
} from './date-utils.ts';
import { clampNumber, parseNumericDraft, stepNumericValue } from './number-utils.ts';

const FORM_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(FORM_DIR, '../..');

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.tsx')) {
      results.push(full);
    }
  }
  return results;
}

test('clampNumber and parseNumericDraft handle edge cases cleanly', () => {
  assert.equal(clampNumber(5, 1, 10), 5);
  assert.equal(clampNumber(-3, 0, 10), 0);
  assert.equal(clampNumber(99, 0, 10), 10);
  assert.equal(clampNumber(42), 42);

  assert.equal(parseNumericDraft(''), null);
  assert.equal(parseNumericDraft('   '), null);
  assert.equal(parseNumericDraft('-'), null);
  assert.equal(parseNumericDraft('.'), null);
  assert.equal(parseNumericDraft('-.'), null);
  assert.equal(parseNumericDraft('abc'), null);
  assert.equal(parseNumericDraft('12.5'), 12.5);
  assert.equal(parseNumericDraft('-3.14'), -3.14);
});

test('stepNumericValue avoids floating point drift and enforces bounds', () => {
  assert.equal(stepNumericValue(0.1, 1, { step: 0.2 }), 0.3);
  assert.equal(stepNumericValue(0.3, -1, { step: 0.1 }), 0.2);
  assert.equal(stepNumericValue(null, 1, { min: 10, step: 5 }), 15);
  assert.equal(stepNumericValue(null, -1, { min: 10, step: 5 }), 10);
  assert.equal(stepNumericValue(95, 1, { max: 100, step: 10 }), 100);
  assert.equal(stepNumericValue(2, -1, { min: 0, max: 10, step: 5 }), 0);
});

test('parseDateValue and formatDateValue support date and datetime formats', () => {
  assert.deepEqual(parseDateValue('2026-12-30', false), {
    year: 2026,
    month: 12,
    day: 30,
    hour: 0,
    minute: 0,
  });
  assert.deepEqual(parseDateValue('2026-12-30T14:05', true), {
    year: 2026,
    month: 12,
    day: 30,
    hour: 14,
    minute: 5,
  });
  assert.equal(parseDateValue('2026-02-29', false), null);
  assert.deepEqual(parseDateValue('2024-02-29', false), {
    year: 2024,
    month: 2,
    day: 29,
    hour: 0,
    minute: 0,
  });
  assert.equal(parseDateValue('2026-12-30T25:00', true), null);

  assert.equal(formatDateValue({ year: 2026, month: 3, day: 5 }, false), '2026-03-05');
  assert.equal(
    formatDateValue({ year: 2026, month: 3, day: 5, hour: 9, minute: 7 }, true),
    '2026-03-05T09:07',
  );
  assert.equal(formatDateDisplay('2026-03-05T09:07', true), '2026-03-05 09:07');
  assert.equal(formatDateDisplay('invalid', false), '');
});

test('buildCalendarCells builds 42 Monday-aligned cells across leap years and year boundaries', () => {
  assert.deepEqual(shiftYearMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(shiftYearMonth(2026, 1, -1), { year: 2025, month: 12 });

  // 2024-02-01 is Thursday (offset 3 from Monday)
  const leapFeb = buildCalendarCells(2024, 2, '2024-02-29');
  assert.equal(leapFeb.length, 42);
  assert.equal(leapFeb[0]?.iso, '2024-01-29');
  assert.equal(leapFeb[0]?.inCurrentMonth, false);
  assert.equal(leapFeb[3]?.iso, '2024-02-01');
  assert.equal(leapFeb[3]?.inCurrentMonth, true);
  assert.ok(leapFeb.some((c) => c.iso === '2024-02-29' && c.inCurrentMonth && c.isToday));

  // 2026-12 transitions cleanly to 2027-01
  const dec2026 = buildCalendarCells(2026, 12, '2026-12-30');
  assert.equal(dec2026.length, 42);
  assert.ok(dec2026.some((c) => c.iso === '2027-01-01' && !c.inCurrentMonth));
});

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('static guard: zero native select/checkbox/date controls across web app', () => {
  const files = collectTsxFiles(WEB_SRC_DIR);
  const violations: string[] = [];

  for (const file of files) {
    const rel = path.relative(WEB_SRC_DIR, file);
    if (rel.startsWith(`components${path.sep}form${path.sep}`)) continue;
    const content = stripComments(fs.readFileSync(file, 'utf8'));

    if (/<select\b/.test(content)) {
      violations.push(`${rel}: forbidden native <select>`);
    }
    if (/type=['"]checkbox['"]/.test(content)) {
      violations.push(`${rel}: forbidden native type="checkbox"`);
    }
    if (/type=['"](date|datetime-local)['"]/.test(content)) {
      violations.push(`${rel}: forbidden native type="date"/"datetime-local"`);
    }
  }

  assert.deepEqual(violations, []);
});

test('static guard: operating-hub uses zero raw input/textarea/select controls and no broken spin keyframe', () => {
  const opHubDir = path.join(WEB_SRC_DIR, 'pages', 'app', 'operating-hub');
  const files = collectTsxFiles(opHubDir);
  const violations: string[] = [];

  for (const file of files) {
    const rel = path.relative(WEB_SRC_DIR, file);
    const content = stripComments(fs.readFileSync(file, 'utf8'));
    if (/<(input|textarea|select)\b/.test(content)) {
      violations.push(`${rel}: forbidden raw <input>/<textarea>/<select>`);
    }
    if (/animation:\s*['"]spin\b/.test(content)) {
      violations.push(`${rel}: broken animation 'spin' (use 'app-spin')`);
    }
  }

  assert.deepEqual(violations, []);
});
