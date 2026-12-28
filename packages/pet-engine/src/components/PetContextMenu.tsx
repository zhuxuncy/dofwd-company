import type { PetInstanceRecord } from '@dofwd-company/contracts';
import { Home, Moon, Settings, Sun } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const VIEWPORT_MARGIN = 12;

/**
 * Ultra-minimal 3-item right-click menu per REQ-055:
 * 1) 睡觉免打扰 / 起来
 * 2) 回到角落
 * 3) 宠物设置 (opens Account Settings -> 伴随宠物 tab)
 */
export function PetContextMenu({
  x,
  y,
  pet,
  onClose,
  onToggleSleep,
  onResetHome,
  onOpenSettings,
}: {
  x: number;
  y: number;
  pet: PetInstanceRecord;
  onClose: () => void;
  onToggleSleep: () => void;
  onResetHome: () => void;
  onOpenSettings: () => void;
}) {
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({
    left: x,
    top: y,
    ready: false,
  });
  const menuRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = useCallback(() => {
    const el = menuRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const menuW = rect.width || 184;
    const menuH = rect.height || 148;

    let top = y + 6;
    if (top + menuH + VIEWPORT_MARGIN > vh) {
      top = y - menuH - 6;
    }
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - menuH - VIEWPORT_MARGIN));

    let left = x + 6;
    if (left + menuW + VIEWPORT_MARGIN > vw) {
      left = x - menuW - 6;
    }
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - menuW - VIEWPORT_MARGIN));

    setPos({ left, top, ready: true });
  }, [x, y]);

  useLayoutEffect(() => {
    updatePosition();
  }, [updatePosition]);

  useEffect(() => {
    const isInside = (target: EventTarget | null) =>
      Boolean(menuRef.current && target instanceof Node && menuRef.current.contains(target));

    const onPointerDown = (e: PointerEvent) => {
      if (!isInside(e.target)) onClose();
    };
    const onContextMenu = (e: MouseEvent) => {
      if (!isInside(e.target)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onBlur = () => onClose();

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      role="menu"
      className={`pet-context-menu ${pos.ready ? 'is-ready' : ''}`}
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="pet-context-header">
        <strong>{pet.name}</strong>
        <span className={pet.sleepState === 'sleeping' ? 'is-sleeping' : 'is-online'}>
          {pet.sleepState === 'sleeping' ? '免打扰' : '在线'}
        </span>
      </div>

      <button type="button" role="menuitem" className="pet-menu-item" onClick={() => { onToggleSleep(); onClose(); }}>
        {pet.sleepState === 'sleeping' ? <Sun size={13} /> : <Moon size={13} />}
        <span>{pet.sleepState === 'sleeping' ? '起来值班' : '睡觉免打扰'}</span>
      </button>
      <button type="button" role="menuitem" className="pet-menu-item" onClick={() => { onResetHome(); onClose(); }}>
        <Home size={13} />
        <span>回到角落</span>
      </button>
      <button type="button" role="menuitem" className="pet-menu-item" onClick={() => { onOpenSettings(); onClose(); }}>
        <Settings size={13} />
        <span>宠物设置</span>
      </button>
    </div>
  );
}
