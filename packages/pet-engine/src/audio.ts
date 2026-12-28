import type { PetVoicePreferences } from '@dofwd-company/contracts';
import type { PetHostAdapter } from './types.js';

export type PetSoundEffect =
  | 'click'
  | 'bounce'
  | 'collide'
  | 'slingshot'
  | 'eat'
  | 'sleep'
  | 'wake'
  | 'chime'
  | 'alert';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => undefined);
  }
  return sharedAudioCtx;
}

export function playPetSfx(effect: PetSoundEffect, enabled: boolean, intensity = 0.7): void {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const gain = ctx.createGain();
  const osc = ctx.createOscillator();
  osc.connect(gain);
  gain.connect(ctx.destination);
  const vol = Math.max(0.02, Math.min(0.22, intensity * 0.14));

  switch (effect) {
    case 'click':
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(760, now + 0.06);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.start(now);
      osc.stop(now + 0.1);
      break;
    case 'bounce':
      osc.type = 'sine';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.08);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      osc.start(now);
      osc.stop(now + 0.11);
      break;
    case 'collide':
      osc.type = 'square';
      osc.frequency.setValueAtTime(290, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.07);
      gain.gain.setValueAtTime(vol * 0.65, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
      osc.start(now);
      osc.stop(now + 0.09);
      break;
    case 'slingshot':
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(260, now);
      osc.frequency.exponentialRampToValueAtTime(640, now + 0.14);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.start(now);
      osc.stop(now + 0.17);
      break;
    case 'eat':
      osc.type = 'sine';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.setValueAtTime(510, now + 0.06);
      osc.frequency.setValueAtTime(460, now + 0.12);
      gain.gain.setValueAtTime(vol * 0.85, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
      osc.start(now);
      osc.stop(now + 0.2);
      break;
    case 'sleep':
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(210, now + 0.24);
      gain.gain.setValueAtTime(vol * 0.7, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.start(now);
      osc.stop(now + 0.3);
      break;
    case 'wake':
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(330, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.16);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.start(now);
      osc.stop(now + 0.22);
      break;
    case 'chime':
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587, now);
      osc.frequency.setValueAtTime(880, now + 0.08);
      gain.gain.setValueAtTime(vol * 0.8, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.start(now);
      osc.stop(now + 0.3);
      break;
    case 'alert':
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.setValueAtTime(320, now + 0.09);
      gain.gain.setValueAtTime(vol * 0.55, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.start(now);
      osc.stop(now + 0.24);
      break;
  }
}

function speakWithBrowser(text: string, prefs: PetVoicePreferences): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'zh-CN';
    utter.volume = Math.max(0, Math.min(1, prefs.volume));
    utter.rate = Math.max(0.5, Math.min(2, prefs.rate));
    if (prefs.voiceId) {
      const match = window.speechSynthesis.getVoices().find((v) => v.voiceURI === prefs.voiceId || v.name === prefs.voiceId);
      if (match) utter.voice = match;
    }
    window.speechSynthesis.speak(utter);
  } catch {
    // Browser blocked autoplay speech
  }
}

export async function speakPetText(
  text: string,
  prefs: PetVoicePreferences,
  adapter: PetHostAdapter,
): Promise<void> {
  if (!prefs.enabled || !text.trim()) return;
  if (prefs.ttsEngine === 'gateway' && adapter.synthesizeSpeech) {
    try {
      const res = await adapter.synthesizeSpeech({
        text: text.slice(0, 400),
        modelId: prefs.modelId,
        voiceId: prefs.voiceId,
        rate: prefs.rate,
      });
      const audio = new Audio(`data:${res.mimeType};base64,${res.wavBase64}`);
      audio.volume = Math.max(0, Math.min(1, prefs.volume));
      await audio.play();
      return;
    } catch {
      // Fall back to browser speech synthesis
    }
  }
  speakWithBrowser(text, prefs);
}

export interface VoiceRecorderHandle {
  stop: () => Promise<string>;
  cancel: () => void;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export function startVoiceInput(adapter: PetHostAdapter): VoiceRecorderHandle | null {
  if (typeof window === 'undefined') return null;

  const RecCtor =
    (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionInstance }).SpeechRecognition ||
    (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionInstance }).webkitSpeechRecognition;

  if (RecCtor) {
    const rec = new RecCtor();
    rec.lang = 'zh-CN';
    rec.interimResults = false;
    rec.continuous = true;
    let transcript = '';
    let resolveStop: ((text: string) => void) | null = null;
    rec.onresult = (ev) => {
      const chunks: string[] = [];
      for (let i = 0; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        if (res && res[0]?.transcript) chunks.push(res[0].transcript);
      }
      transcript = chunks.join('').trim();
    };
    rec.onend = () => {
      if (resolveStop) {
        resolveStop(transcript);
        resolveStop = null;
      }
    };
    rec.onerror = () => {
      if (resolveStop) {
        resolveStop(transcript);
        resolveStop = null;
      }
    };
    try {
      rec.start();
      return {
        stop: () =>
          new Promise<string>((resolve) => {
            resolveStop = resolve;
            try {
              rec.stop();
            } catch {
              resolve(transcript);
            }
          }),
        cancel: () => {
          resolveStop = null;
          try {
            rec.abort();
          } catch {
            // noop
          }
        },
      };
    } catch {
      // Fall through to MediaRecorder
    }
  }

  if (adapter.transcribeSpeech && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
    let mediaRecorder: MediaRecorder | null = null;
    let stream: MediaStream | null = null;
    const chunks: Blob[] = [];
    const startedAt = Date.now();
    const ready = navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((s) => {
        stream = s;
        mediaRecorder = new MediaRecorder(s);
        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        mediaRecorder.start();
      })
      .catch(() => undefined);

    return {
      stop: async () => {
        await ready;
        if (!mediaRecorder || mediaRecorder.state === 'inactive') return '';
        const blob = await new Promise<Blob>((resolve) => {
          mediaRecorder!.onstop = () => resolve(new Blob(chunks, { type: mediaRecorder!.mimeType || 'audio/webm' }));
          mediaRecorder!.stop();
        });
        stream?.getTracks().forEach((t) => t.stop());
        const arr = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]!);
        const base64 = btoa(binary);
        try {
          const out = await adapter.transcribeSpeech!({
            audioBase64: base64,
            durationMs: Date.now() - startedAt,
          });
          return out.text.trim();
        } catch {
          return '';
        }
      },
      cancel: () => {
        try {
          mediaRecorder?.stop();
        } catch {
          // noop
        }
        stream?.getTracks().forEach((t) => t.stop());
      },
    };
  }

  return null;
}
