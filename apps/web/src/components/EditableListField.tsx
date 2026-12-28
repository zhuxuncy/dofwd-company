import { Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';

/**
 * Structured editor replacing crude newline-delimited textareas.
 * - `rows`: discrete single-line entries (ideal for sentences like principles or scenarios).
 * - `chips`: compact pill tags with Enter/comma addition (ideal for audiences or forbidden claims).
 */
export function EditableListField({
  label,
  hint,
  items,
  disabled = false,
  variant,
  tone = 'default',
  placeholder = '输入后按回车添加',
  addLabel = '添加一项',
  maxItems = 20,
  onChange,
}: {
  label: string;
  hint?: string;
  items: string[];
  disabled?: boolean;
  variant: 'rows' | 'chips';
  tone?: 'default' | 'danger';
  placeholder?: string;
  addLabel?: string;
  maxItems?: number;
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState('');

  function commitChips(raw: string) {
    const parts = raw
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const seen = new Set(items);
    const next = [...items];
    for (const part of parts) {
      if (seen.has(part) || next.length >= maxItems) continue;
      seen.add(part);
      next.push(part);
    }
    onChange(next);
    setDraft('');
  }

  function addRow() {
    if (items.length >= maxItems) return;
    onChange([...items, '']);
  }

  function updateRow(idx: number, value: string) {
    const next = [...items];
    next[idx] = value;
    onChange(next);
  }

  function removeAt(idx: number) {
    onChange(items.filter((_, i) => i !== idx));
  }

  if (variant === 'chips') {
    return (
      <div className="tp-field">
        <div className="tp-field-head">
          <span className="tp-field-label">{label}</span>
          {hint && <span className="tp-field-hint">{hint}</span>}
        </div>
        <div className={`tp-chips-wrap ${disabled ? 'is-disabled' : ''}`}>
          {items.map((item, idx) => (
            <span
              key={`${item}-${idx}`}
              className={`tp-chip ${tone === 'danger' ? 'is-danger' : ''}`}
            >
              <span>{item}</span>
              {!disabled && (
                <button
                  type="button"
                  className="tp-chip-x"
                  aria-label={`移除 ${item}`}
                  onClick={() => removeAt(idx)}
                >
                  <X size={11} />
                </button>
              )}
            </span>
          ))}
          {!disabled && items.length < maxItems && (
            <input
              type="text"
              className="tp-chip-input"
              placeholder={items.length === 0 ? placeholder : '继续添加…'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ',') && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  commitChips(draft);
                } else if (e.key === 'Backspace' && !draft && items.length > 0) {
                  removeAt(items.length - 1);
                }
              }}
              onBlur={() => {
                if (draft.trim()) commitChips(draft);
              }}
            />
          )}
          {disabled && items.length === 0 && (
            <span className="muted" style={{ fontSize: 12 }}>暂未填写</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="tp-field">
      <div className="tp-field-head">
        <span className="tp-field-label">{label}</span>
        {hint && <span className="tp-field-hint">{hint}</span>}
      </div>
      <div className="tp-rows-list">
        {items.map((item, idx) => (
          <div key={idx} className="tp-row-edit">
            <span className={`tp-row-num ${tone === 'danger' ? 'is-danger' : ''}`}>
              {idx + 1}
            </span>
            <input
              type="text"
              className="ui-input"
              disabled={disabled}
              placeholder={placeholder}
              value={item}
              onChange={(e) => updateRow(idx, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (item.trim() && idx === items.length - 1) addRow();
                }
              }}
            />
            {!disabled && (
              <button
                type="button"
                className="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon"
                aria-label="删除此条"
                onClick={() => removeAt(idx)}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        ))}
        {items.length === 0 && (
          <div className="muted" style={{ fontSize: 12.5, padding: '4px 0' }}>
            暂未添加条目
          </div>
        )}
        {!disabled && items.length < maxItems && (
          <button
            type="button"
            className="tp-add-row-btn"
            onClick={addRow}
          >
            <Plus size={13} /> {addLabel}
          </button>
        )}
      </div>
    </div>
  );
}
