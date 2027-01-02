import { Minus, Plus } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { clampNumber, parseNumericDraft, stepNumericValue } from './number-utils';

export interface AppNumberInputProps {
  value: number | '';
  onChange: (value: number) => void;
  allowEmpty?: boolean;
  onEmptyChange?: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  showStepper?: boolean;
  prefix?: ReactNode;
  suffix?: ReactNode;
  size?: 'md' | 'sm';
  invalid?: boolean;
  disabled?: boolean;
  placeholder?: string;
  required?: boolean;
  id?: string;
  name?: string;
  className?: string;
  style?: CSSProperties;
  'aria-label'?: string;
}

/**
 * Custom numeric input built on `type="text" inputMode="decimal"` to eliminate
 * native browser spinner arrows across macOS/Windows browsers.
 */
export function AppNumberInput({
  value,
  onChange,
  allowEmpty = false,
  onEmptyChange,
  min,
  max,
  step = 1,
  showStepper = true,
  prefix,
  suffix,
  size = 'md',
  invalid = false,
  disabled = false,
  placeholder,
  required = false,
  id,
  name,
  className,
  style,
  'aria-label': ariaLabel,
}: AppNumberInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string>(() => (value === '' || !Number.isFinite(value) ? '' : String(value)));

  useEffect(() => {
    if (!focused) {
      setDraft(value === '' || !Number.isFinite(value) ? '' : String(value));
    }
  }, [value, focused]);

  const currentNumeric = value === '' || !Number.isFinite(value) ? null : value;

  const commitDraft = (raw: string) => {
    const parsed = parseNumericDraft(raw);
    if (parsed === null) {
      if (allowEmpty) {
        setDraft('');
        onEmptyChange?.(null);
        return;
      }
      const fallback = currentNumeric !== null ? clampNumber(currentNumeric, min, max) : clampNumber(0, min, max);
      setDraft(String(fallback));
      onChange(fallback);
      return;
    }
    const clamped = clampNumber(parsed, min, max);
    setDraft(String(clamped));
    onChange(clamped);
    onEmptyChange?.(clamped);
  };

  const applyStep = (deltaSteps: number) => {
    if (disabled) return;
    const activeNum = focused ? (parseNumericDraft(draft) ?? currentNumeric) : currentNumeric;
    const next = stepNumericValue(activeNum, deltaSteps, { min, max, step });
    setDraft(String(next));
    onChange(next);
    onEmptyChange?.(next);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      applyStep(1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      applyStep(-1);
    }
  };

  const atMin = typeof min === 'number' && currentNumeric !== null && currentNumeric <= min;
  const atMax = typeof max === 'number' && currentNumeric !== null && currentNumeric >= max;

  return (
    <div
      className={[
        'app-input-wrap',
        'app-number-wrap',
        size === 'sm' ? 'is-sm' : '',
        invalid ? 'is-invalid' : '',
        disabled ? 'is-disabled' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
    >
      {prefix != null && <span className="app-input-affix is-prefix">{prefix}</span>}

      {/* Keep <input> before stepper buttons so clicking an enclosing <label> focuses the input */}
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        inputMode="decimal"
        value={draft}
        disabled={disabled}
        required={required}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        className="app-input-inner app-number-inner"
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          commitDraft(draft);
        }}
        onKeyDown={handleKeyDown}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw !== '' && !/^-?\d*\.?\d*$/.test(raw)) {
            return;
          }
          setDraft(raw);
          const parsed = parseNumericDraft(raw);
          if (parsed !== null) {
            onChange(parsed);
            onEmptyChange?.(parsed);
          } else if (allowEmpty && raw === '') {
            onEmptyChange?.(null);
          }
        }}
      />

      {suffix != null && <span className="app-input-affix is-suffix">{suffix}</span>}

      {showStepper && (
        <div className="app-number-steppers" aria-hidden="true">
          <button
            type="button"
            tabIndex={-1}
            className="app-number-step-btn"
            disabled={disabled || atMin}
            aria-label="减少"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyStep(-1)}
          >
            <Minus size={12} />
          </button>
          <button
            type="button"
            tabIndex={-1}
            className="app-number-step-btn"
            disabled={disabled || atMax}
            aria-label="增加"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => applyStep(1)}
          >
            <Plus size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
