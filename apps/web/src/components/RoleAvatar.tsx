import {
  Briefcase,
  Calculator,
  Compass,
  Crown,
  Headphones,
  Megaphone,
  PenTool,
  ShieldCheck,
  TrendingUp,
  Wrench,
} from 'lucide-react';
import { ROLE_META } from '../lib/roleCatalog';

function RoleIcon({ code, size }: { code: string; size: number }) {
  const props = { size, strokeWidth: 2 };
  switch (code) {
    case 'A01': return <Crown {...props} />;
    case 'A02': return <Compass {...props} />;
    case 'A03': return <Calculator {...props} />;
    case 'A04': return <PenTool {...props} />;
    case 'A05': return <TrendingUp {...props} />;
    case 'A06': return <Briefcase {...props} />;
    case 'A07': return <Megaphone {...props} />;
    case 'A08': return <Headphones {...props} />;
    case 'A09': return <ShieldCheck {...props} />;
    default: return <Wrench {...props} />;
  }
}

export function RoleAvatar({ code, size = 38 }: { code: string; size?: number }) {
  const meta = ROLE_META[code] ?? {
    bg: 'var(--bg-subtle)',
    fg: 'var(--fg-secondary)',
  };
  return (
    <span
      className="role-avatar"
      style={{
        width: size,
        height: size,
        backgroundColor: 'var(--bg-surface)',
        backgroundImage: `linear-gradient(${meta.bg}, ${meta.bg})`,
        color: meta.fg,
      }}
      aria-hidden="true"
    >
      <RoleIcon code={code} size={Math.max(13, Math.round(size * 0.48))} />
    </span>
  );
}

export function AvatarStack({ codes }: { codes: string[] }) {
  const visible = codes.slice(0, 5);
  if (visible.length === 0) return null;
  return (
    <div className="avatar-stack" aria-label="已就绪岗位">
      {visible.map((code, idx) => (
        <RoleAvatar key={`${code}-${idx}`} code={code} size={26} />
      ))}
    </div>
  );
}
