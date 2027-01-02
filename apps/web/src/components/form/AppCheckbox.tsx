import { Check, Minus } from 'lucide-react';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';

export interface AppCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  indeterminate?: boolean;
  disabled?: boolean;
  size?: 'md' | 'sm';
  label?: ReactNode;
  id?: string;
  className?: string;
  style?: CSSProperties;
  'aria-label'?: string;
}

/**
 * Custom-drawn checkbox control using `<button role="checkbox">` — zero native
 * browser checkbox rendering.
 */
export function AppCheckbox({
  checked,
  onChange,
  indeterminate = false,
  disabled = false,
  size = 'md',
  label,
  id,
  className,
  style,
  'aria-label': ariaLabel,
}: AppCheckboxProps) {
  const handleToggle = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    e.stopPropagation();
    onChange(!checked);
  };

  const iconSize = size === 'sm' ? 11 : 12;

  const box = (
    <button
      id={id}
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={handleToggle}
      className={[
        'app-checkbox-box',
        size === 'sm' ? 'is-sm' : '',
        checked ? 'is-checked' : '',
        indeterminate ? 'is-indeterminate' : '',
        disabled ? 'is-disabled' : '',
        label == null ? (className ?? '') : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={label == null ? style : undefined}
    >
      {indeterminate ? (
        <Minus size={iconSize} strokeWidth={2.75} />
      ) : checked ? (
        <Check size={iconSize} strokeWidth={2.75} />
      ) : null}
    </button>
  );

  if (label == null) {
    return box;
  }

  // Click handler lives solely on the `<button>` so wrapping `<label>` activation fires once.
  return (
    <label
      className={[
        'app-checkbox-label',
        size === 'sm' ? 'is-sm' : '',
        disabled ? 'is-disabled' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
    >
      {box}
      <span className="app-checkbox-text">{label}</span>
    </label>
  );
}
