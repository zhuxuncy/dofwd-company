export interface StepNumericOptions {
  min?: number;
  max?: number;
  step?: number;
}

export function clampNumber(value: number, min?: number, max?: number): number {
  let next = value;
  if (typeof min === 'number' && Number.isFinite(min) && next < min) {
    next = min;
  }
  if (typeof max === 'number' && Number.isFinite(max) && next > max) {
    next = max;
  }
  return next;
}

export function parseNumericDraft(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
    return null;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function getDecimalPlaces(num: number): number {
  const text = String(num);
  if (text.includes('e-') || text.includes('E-')) {
    const [base = '', exp = '0'] = text.split(/[eE]-/);
    const frac = base.split('.')[1]?.length ?? 0;
    return frac + Number(exp);
  }
  const dotIdx = text.indexOf('.');
  return dotIdx === -1 ? 0 : text.length - dotIdx - 1;
}

export function stepNumericValue(
  current: number | null,
  deltaSteps: number,
  opts: StepNumericOptions = {},
): number {
  const step = typeof opts.step === 'number' && Number.isFinite(opts.step) && opts.step > 0 ? opts.step : 1;
  const base =
    current !== null && Number.isFinite(current)
      ? current
      : typeof opts.min === 'number' && Number.isFinite(opts.min)
        ? opts.min
        : 0;
  const raw = base + deltaSteps * step;
  const precision = Math.max(getDecimalPlaces(step), getDecimalPlaces(base));
  const rounded = precision > 0 ? Number(raw.toFixed(Math.min(precision, 10))) : Math.round(raw);
  return clampNumber(rounded, opts.min, opts.max);
}
