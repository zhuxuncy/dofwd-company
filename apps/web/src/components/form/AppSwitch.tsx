import type { CSSProperties, MouseEvent, ReactNode } from 'react';

export interface AppSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  size?: 'md' | 'sm';
  label?: ReactNode;
  id?: string;
  className?: string;
  style?: CSSProperties;
  'aria-label'?: string;
}

/**
 * Custom toggle switch rendered with `<button role="switch">`.
 */
export function AppSwitch({
  checked,
  onChange,
  disabled = false,
  size = 'md',
  label,
  id,
  className,
  style,
  'aria-label': ariaLabel,
}: AppSwitchProps) {
  const handleToggle = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    e.stopPropagation();
    onChange(!checked);
  };

  const control = (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={handleToggle}
      className={[
        'app-switch',
        size === 'sm' ? 'is-sm' : '',
        checked ? 'is-checked' : '',
        disabled ? 'is-disabled' : '',
        label == null ? (className ?? '') : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={label == null ? style : undefined}
    >
      <span className="app-switch-thumb" aria-hidden="true" />
    </button>
  );

  if (label == null) {
    return control;
  }

  return (
    <label
      className={[
        'app-switch-label',
        size === 'sm' ? 'is-sm' : '',
        disabled ? 'is-disabled' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
    >
      {control}
      <span className="app-switch-text">{label}</span>
    </label>
  );
}
