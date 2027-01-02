import {
  forwardRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type TextareaHTMLAttributes,
} from 'react';

export interface AppTextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  showCount?: boolean;
  onValueChange?: (value: string) => void;
  wrapperClassName?: string;
  wrapperStyle?: CSSProperties;
}

/**
 * Custom styled multi-line textarea with unified focus ring, custom thin scrollbar,
 * and optional character counter.
 */
export const AppTextarea = forwardRef<HTMLTextAreaElement, AppTextareaProps>(function AppTextarea(
  {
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

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    if (!isControlled) {
      setInternalText(next);
    }
    onChange?.(e);
    onValueChange?.(next);
  };

  const showCounter = showCount && typeof maxLength === 'number' && maxLength > 0;

  return (
    <div
      className={[
        'app-textarea-wrap',
        invalid ? 'is-invalid' : '',
        disabled ? 'is-disabled' : '',
        showCounter ? 'has-count' : '',
        wrapperClassName ?? '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ ...wrapperStyle, ...style }}
    >
      <textarea
        {...rest}
        ref={ref}
        value={isControlled ? textValue : undefined}
        defaultValue={isControlled ? undefined : defaultValue}
        disabled={disabled}
        maxLength={maxLength}
        aria-invalid={invalid || rest['aria-invalid'] || undefined}
        className="app-textarea-inner"
        onChange={handleChange}
      />
      {showCounter && (
        <div className="app-textarea-footer" aria-hidden="true">
          <span className="app-input-count">
            {textValue.length}/{maxLength}
          </span>
        </div>
      )}
    </div>
  );
});
