import { Eye, EyeOff, X } from 'lucide-react';
import {
  forwardRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';

export type AppInputType = 'text' | 'password' | 'email' | 'url' | 'search';

export interface AppInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix' | 'type'> {
  type?: AppInputType;
  size?: 'md' | 'sm';
  prefix?: ReactNode;
  suffix?: ReactNode;
  clearable?: boolean;
  invalid?: boolean;
  showCount?: boolean;
  onValueChange?: (value: string) => void;
  wrapperClassName?: string;
  wrapperStyle?: CSSProperties;
}

/**
 * Custom styled single-line text input avoiding browser-default borders,
 * focus rings, search clear icons, and password reveal buttons.
 */
export const AppInput = forwardRef<HTMLInputElement, AppInputProps>(function AppInput(
  {
    type = 'text',
    size = 'md',
    prefix,
    suffix,
    clearable = false,
    invalid = false,
    showCount = false,
    onValueChange,
    onChange,
    value,
    defaultValue,
    disabled = false,
    maxLength,
    className,
    style,
    wrapperClassName,
    wrapperStyle,
    ...rest
  },
  ref,
) {
  const [revealPassword, setRevealPassword] = useState(false);
  const [internalText, setInternalText] = useState(() =>
    typeof defaultValue === 'string' || typeof defaultValue === 'number'
      ? String(defaultValue)
      : '',
  );

  const isControlled = value !== undefined;
  const textValue = isControlled
    ? typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : ''
    : internalText;

  const effectiveType = type === 'password' && revealPassword ? 'text' : type;

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    if (!isControlled) {
      setInternalText(next);
    }
    onChange?.(e);
    onValueChange?.(next);
  };

  const handleClear = () => {
    if (!isControlled) {
      setInternalText('');
    }
    onValueChange?.('');
    if (onChange) {
      const syntheticEvent = {
        target: { value: '' },
        currentTarget: { value: '' },
      } as ChangeEvent<HTMLInputElement>;
      onChange(syntheticEvent);
    }
  };

  const showClearBtn = clearable && !disabled && textValue.length > 0;
  const showPwdToggle = type === 'password' && !disabled;
  const showCounter = showCount && typeof maxLength === 'number' && maxLength > 0;

  return (
    <div
      className={[
        'app-input-wrap',
        size === 'sm' ? 'is-sm' : '',
        invalid ? 'is-invalid' : '',
        disabled ? 'is-disabled' : '',
        wrapperClassName ?? '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ ...wrapperStyle, ...style }}
    >
      {prefix != null && <span className="app-input-affix is-prefix">{prefix}</span>}

      {/* Keep <input> ahead of interactive adornments so wrapping <label> clicks focus the input */}
      <input
        {...rest}
        ref={ref}
        type={effectiveType}
        value={isControlled ? textValue : undefined}
        defaultValue={isControlled ? undefined : defaultValue}
        disabled={disabled}
        maxLength={maxLength}
        aria-invalid={invalid || rest['aria-invalid'] || undefined}
        className="app-input-inner"
        onChange={handleChange}
      />

      {showCounter && (
        <span className="app-input-count" aria-hidden="true">
          {textValue.length}/{maxLength}
        </span>
      )}
      {showClearBtn && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="清空输入"
          className="app-input-action-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleClear}
        >
          <X size={13} />
        </button>
      )}
      {showPwdToggle && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={revealPassword ? '隐藏密码' : '显示密码'}
          className="app-input-action-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setRevealPassword((prev) => !prev)}
        >
          {revealPassword ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
      )}
      {suffix != null && <span className="app-input-affix is-suffix">{suffix}</span>}
    </div>
  );
});
