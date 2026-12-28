import {
  DEFAULT_PET_EVENT_PREFERENCES,
  type PetAnimationBucket,
  type PetBalanceItem,
  type PetBalanceTier,
  type PetInstanceRecord,
  type PetPackRecord,
  type PetPreferences,
  type PetWorkStateSignal,
} from '@dofwd-company/contracts';
import { X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { playPetSfx, speakPetText } from '../audio.js';
import { clampPetBodiesToBounds, createPetBody, stepPetPhysics, type PetPhysicsBody } from '../physics.js';
import { VideoPackRenderer } from '../renderers/VideoPackRenderer.js';
import { WallERobotRenderer } from '../renderers/WallERobotRenderer.js';
import { resolveActiveBucket } from '../state-machine.js';
import type {
  PetCompanyEventView,
  PetCoordinatorChatBridge,
  PetEventsBridge,
  PetHostAdapter,
  PetHubTab,
  PetNativeInboxBridge,
  PetNativeNotesBridge,
} from '../types.js';
import { PetContextMenu } from './PetContextMenu.js';
import { PetEmbodiedHub } from './PetEmbodiedHub.js';

function balanceRank(tier: PetBalanceTier): number {
  switch (tier) {
    case 'critical': return 4;
    case 'low': return 3;
    case 'healthy': return 2;
    case 'abundant': return 1;
    default: return 0;
  }
}

interface ActiveEventBubble {
  id: string;
  severity: 'info' | 'important' | 'critical';
  title: string;
  summary: string;
  event: PetCompanyEventView | null;
  expiresAt: number; // 0 = persistent until dismissed
}

export function PetStage({
  adapter,
  workState,
  coordinatorBridge,
  eventsBridge,
  inboxBridge,
  notesBridge,
  latestIncomingEvent,
  reloadToken = 0,
  onOpenSettings,
  onHubOpenChange,
  onPreferencesChange,
  onWorkSessionFocus,
}: {
  adapter: PetHostAdapter;
  workState: PetWorkStateSignal;
  coordinatorBridge?: PetCoordinatorChatBridge;
  eventsBridge?: PetEventsBridge;
  inboxBridge?: PetNativeInboxBridge;
  notesBridge?: PetNativeNotesBridge;
  latestIncomingEvent?: PetCompanyEventView | null;
  reloadToken?: number;
  onOpenSettings?: () => void;
  onHubOpenChange?: (open: boolean) => void;
  onPreferencesChange?: (prefs: PetPreferences) => void;
  onWorkSessionFocus?: (sessionId: string | null | undefined) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [pet, setPet] = useState<PetInstanceRecord | null>(null);
  const [packs, setPacks] = useState<PetPackRecord[]>([]);
  const [preferences, setPreferences] = useState<PetPreferences | null>(null);
  const [balances, setBalances] = useState<PetBalanceItem[]>([]);

  const [hubOpen, setHubOpen] = useState(false);
  const [hubTab, setHubTab] = useState<PetHubTab>('coordinator');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [eventBubble, setEventBubble] = useState<ActiveEventBubble | null>(null);
  const [transientMoodBucket, setTransientMoodBucket] = useState<PetAnimationBucket | null>(null);

  const [lookPointer, setLookPointer] = useState<{ x: number; y: number }>({ x: 800, y: 500 });
  const [renderTick, setRenderTick] = useState(0);

  const bodyRef = useRef<PetPhysicsBody | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
    lastTime: number;
    vx: number;
    vy: number;
    moved: boolean;
  } | null>(null);
  const transientTimerRef = useRef<number | null>(null);
  const lastEventIdRef = useRef<string | null>(null);
  const lastCoalesceByCatRef = useRef<Map<string, { at: number; count: number; severity: 'info' | 'important' | 'critical' }>>(new Map());
  const prevWorkStateRef = useRef<PetWorkStateSignal['state']>('idle');

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await adapter.bootstrap();
      setPet(data.pets[0] ?? null);
      setPacks(data.packs);
      setPreferences(data.preferences);
      onPreferencesChange?.(data.preferences);
      setBalances(data.balances);
      setLoaded(true);
    } catch {
      // Remain quiet if backend is restarting
    }
  }, [adapter, onPreferencesChange]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap, reloadToken]);

  useEffect(() => {
    onHubOpenChange?.(hubOpen);
  }, [hubOpen, onHubOpenChange]);

  useEffect(() => {
    return () => {
      if (transientTimerRef.current) window.clearTimeout(transientTimerRef.current);
    };
  }, []);

  // Synchronize single core pet physics body
  useEffect(() => {
    if (!pet) return;
    const width = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const height = typeof window !== 'undefined' ? window.innerHeight : 720;
    if (bodyRef.current && bodyRef.current.id === pet.id) {
      bodyRef.current.radius = 48 * Math.max(0.6, Math.min(2.0, pet.scale));
      bodyRef.current.sleeping = pet.sleepState === 'sleeping';
      clampPetBodiesToBounds([bodyRef.current], { width, height, padding: 12 });
    } else {
      const defaultX = Math.max(80, width - 96);
      const defaultY = Math.max(120, height - 108);
      bodyRef.current = createPetBody({
        id: pet.id,
        x: pet.posX !== null ? Math.min(Math.max(56, pet.posX), width - 56) : defaultX,
        y: pet.posY !== null ? Math.min(Math.max(56, pet.posY), height - 56) : defaultY,
        scale: pet.scale,
        sleeping: pet.sleepState === 'sleeping',
      });
    }
  }, [pet]);

  // Keep pet inside viewport on resize
  useEffect(() => {
    const onResize = () => {
      if (!bodyRef.current) return;
      clampPetBodiesToBounds([bodyRef.current], {
        width: window.innerWidth,
        height: window.innerHeight,
        padding: 12,
      });
      setRenderTick((t) => (t + 1) % 1_000_000);
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 60fps physics loop (gravity, squash, drag-fling, safe right-edge patrol)
  useEffect(() => {
    if (!preferences || !loaded) return;
    let rafId = 0;
    let lastTs = performance.now();
    const frame = (ts: number) => {
      const dt = Math.min(0.05, (ts - lastTs) / 1000);
      lastTs = ts;
      const body = bodyRef.current;
      if (body) {
        const events = stepPetPhysics(
          [body],
          { width: window.innerWidth, height: window.innerHeight, padding: 12 },
          preferences.physics,
          dt,
        );
        for (const ev of events) {
          if (ev.type === 'bounce' && ev.intensity > 0.35) {
            playPetSfx('bounce', preferences.soundEffectsEnabled, ev.intensity);
          }
        }
        setRenderTick((t) => (t + 1) % 1_000_000);
      }
      rafId = window.requestAnimationFrame(frame);
    };
    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, [preferences, loaded]);

  // Gentle right-margin patrol when idle & awake (never blocks center chat composer)
  useEffect(() => {
    if (!pet || pet.sleepState === 'sleeping' || hubOpen || workState.state !== 'idle') return;
    const timer = window.setInterval(() => {
      const body = bodyRef.current;
      if (!body || !body.grounded || body.dragging || body.walkTarget) return;
      if (Math.random() > 0.38) return;
      const vw = window.innerWidth;
      const margin = body.radius + 18;
      if (vw >= 768) {
        const minX = Math.max(margin, vw - 220);
        const maxX = Math.max(minX, vw - margin);
        body.walkTarget = { x: minX + Math.random() * (maxX - minX), y: body.y };
      }
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [pet, hubOpen, workState.state]);

  // Pointer tracking, drag/fling, and click-to-toggle 4-in-1 hub
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      setLookPointer({ x: e.clientX, y: e.clientY });
      if (adapter.setMouseIgnore) {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        adapter.setMouseIgnore(!el?.closest('.pet-interactive'));
      }
      const drag = dragRef.current;
      const body = bodyRef.current;
      if (drag && body && e.pointerId === drag.pointerId) {
        const now = performance.now();
        const dt = Math.max(0.008, (now - drag.lastTime) / 1000);
        const dx = e.clientX - drag.lastX;
        const dy = e.clientY - drag.lastY;
        if (Math.hypot(dx, dy) > 4) drag.moved = true;
        body.x = e.clientX;
        body.y = e.clientY;
        drag.vx = drag.vx * 0.4 + (dx / dt) * 0.6;
        drag.vy = drag.vy * 0.4 + (dy / dt) * 0.6;
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        drag.lastTime = now;
      }
    };

    const onUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      const body = bodyRef.current;
      if (!drag || !body || e.pointerId !== drag.pointerId) return;
      dragRef.current = null;
      body.dragging = false;

      if (drag.moved) {
        body.vx = Math.max(-1400, Math.min(1400, drag.vx));
        body.vy = Math.max(-1400, Math.min(1400, drag.vy));
        void adapter.updatePet(body.id, { posX: body.x, posY: body.y }).catch(() => undefined);
      } else if (pet) {
        // Click wakes sleeping pet or toggles the 4-in-1 embodied hub
        if (pet.sleepState === 'sleeping') {
          void adapter.updatePet(pet.id, { sleepState: 'awake' }).then((updated) => {
            setPet(updated);
            playPetSfx('wake', preferences?.soundEffectsEnabled ?? true);
            setHubTab('coordinator');
            setHubOpen(true);
          });
        } else {
          playPetSfx('click', preferences?.soundEffectsEnabled ?? true, 0.55);
          setHubOpen((v) => !v);
        }
      }
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [adapter, pet, preferences?.soundEffectsEnabled]);

  // Auto-expire non-persistent event bubbles
  useEffect(() => {
    const timer = window.setInterval(() => {
      setEventBubble((cur) => {
        if (!cur || cur.expiresAt === 0) return cur;
        return cur.expiresAt > Date.now() ? cur : null;
      });
    }, 800);
    return () => window.clearInterval(timer);
  }, []);

  // React to incoming real-time company events with 15s coalescing & 3-tier feedback
  useEffect(() => {
    if (!latestIncomingEvent || !pet || !preferences) return;
    if (latestIncomingEvent.id === lastEventIdRef.current) return;
    lastEventIdRef.current = latestIncomingEvent.id;

    // Quiet sleep mode: events stay recorded in the 公司动态 tab without disturbing
    if (pet.sleepState === 'sleeping') return;

    const eventPrefs = preferences.events ?? DEFAULT_PET_EVENT_PREFERENCES;
    if (eventPrefs.categories[latestIncomingEvent.category] === false) return;

    const windowMs = (eventPrefs.coalesceWindowSec ?? 15) * 1000;
    const now = Date.now();
    const prev = lastCoalesceByCatRef.current.get(latestIncomingEvent.category);
    const severityRank = { info: 1, important: 2, critical: 3 } as const;

    let mergedCount = 1;
    if (prev && windowMs > 0 && now - prev.at <= windowMs) {
      // Do not downgrade an active higher-severity alert inside the coalesce window
      if (severityRank[latestIncomingEvent.severity] < severityRank[prev.severity]) {
        return;
      }
      mergedCount = prev.count + 1;
      lastCoalesceByCatRef.current.set(latestIncomingEvent.category, {
        at: prev.at,
        count: mergedCount,
        severity: latestIncomingEvent.severity,
      });
    } else {
      lastCoalesceByCatRef.current.set(latestIncomingEvent.category, {
        at: now,
        count: 1,
        severity: latestIncomingEvent.severity,
      });
    }

    const bucketMap: Record<PetCompanyEventView['mood'], PetAnimationBucket> = {
      work: 'work',
      thinking: 'thinking',
      waiting: 'waiting',
      celebrate: 'celebrate',
      alert: 'alert',
      curious: 'play',
      idle: 'idle',
    };
    const isCritical = latestIncomingEvent.severity === 'critical';
    const isImportant = latestIncomingEvent.severity === 'important';
    const durationMs = isCritical ? 0 : isImportant ? 8000 : 5000;
    const nextBucket: PetAnimationBucket = isCritical ? 'alert' : bucketMap[latestIncomingEvent.mood];

    setTransientMoodBucket(nextBucket);
    if (transientTimerRef.current) window.clearTimeout(transientTimerRef.current);
    transientTimerRef.current = window.setTimeout(
      () => setTransientMoodBucket(null),
      isCritical ? 6000 : durationMs,
    );

    setEventBubble({
      id: latestIncomingEvent.id,
      severity: latestIncomingEvent.severity,
      title: mergedCount > 1 ? `${latestIncomingEvent.title}（+${mergedCount - 1}）` : latestIncomingEvent.title,
      summary: latestIncomingEvent.summary,
      event: latestIncomingEvent,
      expiresAt: durationMs === 0 ? 0 : now + durationMs,
    });

    if (isCritical) {
      playPetSfx('alert', preferences.soundEffectsEnabled, 0.9);
      if (eventPrefs.speakCritical && preferences.voice.enabled) {
        void speakPetText(`${latestIncomingEvent.title}。${latestIncomingEvent.summary}`, preferences.voice, adapter);
      }
    } else if (isImportant) {
      playPetSfx(latestIncomingEvent.mood === 'alert' ? 'alert' : 'chime', preferences.soundEffectsEnabled, 0.72);
    }

    if ((isCritical || isImportant) && preferences.notificationsEnabled && document.visibilityState !== 'visible') {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const n = new Notification(latestIncomingEvent.title, { body: latestIncomingEvent.summary });
        n.onclick = () => {
          window.focus();
          eventsBridge?.openEventTarget(latestIncomingEvent);
          n.close();
        };
      }
    }
  }, [latestIncomingEvent, pet, preferences, adapter, eventsBridge]);

  // Brief celebratory reaction when coordinator completes a turn
  useEffect(() => {
    const prev = prevWorkStateRef.current;
    prevWorkStateRef.current = workState.state;
    if (prev === workState.state || !pet || pet.sleepState === 'sleeping') return;
    if (workState.state === 'completed') {
      playPetSfx('chime', preferences?.soundEffectsEnabled ?? true, 0.8);
      setTransientMoodBucket('celebrate');
      if (transientTimerRef.current) window.clearTimeout(transientTimerRef.current);
      transientTimerRef.current = window.setTimeout(() => setTransientMoodBucket(null), 4000);
      setEventBubble({
        id: `work-done-${Date.now()}`,
        severity: 'important',
        title: '总控任务已完成',
        summary: workState.headline || '点击查看回复详情',
        event: null,
        expiresAt: Date.now() + 7000,
      });
    } else if (workState.state === 'emergency_stop') {
      playPetSfx('alert', preferences?.soundEffectsEnabled ?? true, 0.9);
    }
  }, [workState, pet, preferences?.soundEffectsEnabled]);

  const primaryBalanceTier = useMemo<PetBalanceTier>(() => {
    let worst: PetBalanceTier = 'unknown';
    for (const item of balances) {
      if (balanceRank(item.tier) > balanceRank(worst)) worst = item.tier;
    }
    return worst;
  }, [balances]);

  if (!loaded || !pet || !preferences || !bodyRef.current) return null;

  const body = bodyRef.current;
  const pack = packs.find((p) => p.id === pet.packId) ?? packs[0];
  if (!pack) return null;

  const bucket = resolveActiveBucket({
    sleeping: pet.sleepState === 'sleeping',
    dragging: body.dragging,
    eating: false,
    chatOpen: hubOpen,
    walking: Boolean(body.walkTarget || Math.abs(body.vx) > 25),
    celebrating: transientMoodBucket === 'celebrate' || workState.state === 'completed',
    manualOverrideBucket: transientMoodBucket,
    workState: workState.state,
    ambientPlay: false,
  });

  const dx = (lookPointer.x - body.x) / 300;
  const dy = (lookPointer.y - body.y) / 300;
  const sizePx = Math.round(92 * pet.scale);
  const showWorkHeadline =
    !eventBubble && pet.sleepState === 'awake' && workState.state !== 'idle' && workState.headline;
  const unreadEvents = eventsBridge?.unreadCount ?? 0;

  const walleFallback = (
    <WallERobotRenderer
      bucket={bucket}
      sleepPose={pet.sleepPose}
      facing={body.facing}
      balanceTier={primaryBalanceTier}
      lookTarget={{ dx, dy }}
      accentColor={pack.manifest.accentColor}
    />
  );

  return (
    <div className="pet-stage" data-tick={renderTick}>
      <div
        className="pet-actor pet-interactive"
        style={{
          left: body.x,
          top: body.y,
          width: sizePx,
          height: sizePx,
          transform: `translate(-50%, -50%) rotate(${body.rotation}rad) scale(${body.squashX}, ${body.squashY})`,
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          setContextMenu(null);
          body.dragging = true;
          body.walkTarget = null;
          dragRef.current = {
            pointerId: e.pointerId,
            lastX: e.clientX,
            lastY: e.clientY,
            lastTime: performance.now(),
            vx: 0,
            vy: 0,
            moved: false,
          };
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {unreadEvents > 0 && !hubOpen && (
          <span className="pet-actor-unread-dot" aria-label={`${unreadEvents} 条新动态`}>
            {unreadEvents > 9 ? '9+' : unreadEvents}
          </span>
        )}

        <div className={`pet-overhead ${body.y < 180 ? 'is-below' : ''}`}>
          {eventBubble && (
            <div
              className={`pet-bubble pet-event-bubble is-${eventBubble.severity}`}
              onClick={(e) => {
                e.stopPropagation();
                if (eventBubble.event) {
                  eventsBridge?.openEventTarget(eventBubble.event);
                } else {
                  setHubTab('events');
                  setHubOpen(true);
                }
                setEventBubble(null);
              }}
            >
              <div className="pet-event-bubble-head">
                <strong>{eventBubble.title}</strong>
                {eventBubble.severity === 'critical' && (
                  <button
                    type="button"
                    className="pet-icon-btn"
                    title="关闭告警"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEventBubble(null);
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              <div className="pet-event-bubble-body">{eventBubble.summary}</div>
            </div>
          )}

          {showWorkHeadline && (
            <button
              type="button"
              className={`pet-status-pill is-${workState.state}`}
              onClick={(e) => {
                e.stopPropagation();
                onWorkSessionFocus?.(workState.sessionId);
              }}
            >
              {workState.headline}
            </button>
          )}
        </div>

        {pack.rendererKind === 'video_pack' ? (
          <VideoPackRenderer
            manifest={pack.manifest}
            bucket={bucket}
            facing={body.facing}
            fallback={walleFallback}
          />
        ) : (
          walleFallback
        )}
      </div>

      {contextMenu && (
        <div className="pet-interactive">
          <PetContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            pet={pet}
            onClose={() => setContextMenu(null)}
            onToggleSleep={() => {
              const nextState = pet.sleepState === 'sleeping' ? 'awake' : 'sleeping';
              void adapter.updatePet(pet.id, { sleepState: nextState }).then((updated) => {
                setPet(updated);
                playPetSfx(nextState === 'sleeping' ? 'sleep' : 'wake', preferences.soundEffectsEnabled);
              });
            }}
            onResetHome={() => {
              body.x = Math.max(80, window.innerWidth - 96);
              body.y = Math.max(120, window.innerHeight - 108);
              body.vx = 0;
              body.vy = 0;
              body.walkTarget = null;
              void adapter.updatePet(pet.id, { posX: body.x, posY: body.y }).catch(() => undefined);
            }}
            onOpenSettings={() => {
              if (onOpenSettings) onOpenSettings();
            }}
          />
        </div>
      )}

      {hubOpen && (
        <div className="pet-interactive">
          <PetEmbodiedHub
            pet={pet}
            adapter={adapter}
            mode={adapter.mode}
            voicePrefs={preferences.voice}
            activeTab={hubTab}
            onChangeTab={setHubTab}
            coordinatorBridge={coordinatorBridge}
            eventsBridge={eventsBridge}
            inboxBridge={inboxBridge}
            notesBridge={notesBridge}
            onClose={() => setHubOpen(false)}
          />
        </div>
      )}
    </div>
  );
}
