import type { CaptureActivity } from '../audio/messages';
import type { AudioSettings } from '../audio/settings';
import type { PeerView } from '../mesh/mesh';
import type { PeerStats } from '../mesh/stats';
import { initScreenProbe } from './screen-probe';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const COLUMNS: (keyof PeerStats)[] = ['rttMs', 'jitterMs', 'jitterBufferMs', 'lossPct', 'candidateType', 'estimateMs'];
const fmt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

function cell(k: keyof PeerStats, v: number | string | null): string {
  if (v === null) return 'n. v.';
  if (typeof v === 'string') return v;
  return k === 'lossPct' ? `${fmt.format(v)} %` : `${fmt.format(v)} ms`;
}

export interface PlaybackState {
  paused: boolean;
  muted: boolean;
  volume: number;
  readyState: number;
  track: { readyState: string; enabled: boolean; muted: boolean } | null;
}

/** Zustand des <audio>-Elements eines Teilnehmers, in Worten: zeigt, wo die Wiedergabe hängt. */
export function playbackText(p: PlaybackState | null): string {
  if (!p) return 'kein Element';
  if (!p.track) return 'keine Spur';
  if (p.track.readyState === 'ended') return 'Spur beendet';
  if (!p.track.enabled) return 'Spur abgeschaltet';
  if (p.paused) return 'pausiert';
  if (p.muted) return 'stumm (Element)';
  if (p.volume === 0) return 'Lautstärke 0';
  const vol = `${Math.round(p.volume * 100)} %`;
  // HAVE_CURRENT_DATA = 2: darunter ist noch nichts zum Abspielen da.
  if (p.readyState < 2) return `wartet auf Daten · ${vol}`;
  if (p.track.muted) return `läuft, Spur ohne Daten · ${vol}`;
  return `läuft · ${vol}`;
}

/** Windows kennt ein Standard- und ein Kommunikationsgerät; <audio> spielt auf dem Standardgerät. */
export function outputText(devices: MediaDeviceInfo[]): string {
  const outs = devices.filter((d) => d.kind === 'audiooutput');
  if (outs.length === 0) return 'Ausgabe: n. v.';
  const named = outs.filter((d) => d.deviceId === 'default' || d.deviceId === 'communications');
  const shown = (named.length ? named : outs.slice(0, 1)).map((d) => d.label).filter(Boolean);
  return `Ausgabe: ${shown.length ? shown.join(' · ') : 'Gerätename n. v.'}`;
}

function playbackOf(peerId: string): PlaybackState | null {
  const el = document.querySelector<HTMLAudioElement>(`#audio audio[data-peer="${CSS.escape(peerId)}"]`);
  if (!el) return null;
  const t = el.srcObject instanceof MediaStream ? el.srcObject.getAudioTracks()[0] : undefined;
  return {
    paused: el.paused,
    muted: el.muted,
    volume: el.volume,
    readyState: el.readyState,
    track: t ? { readyState: t.readyState, enabled: t.enabled, muted: t.muted } : null,
  };
}

export interface DebugOptions {
  peers: () => PeerView[];
  stats: () => Promise<Record<string, PeerStats>>;
  activity: () => CaptureActivity;
  settings: () => AudioSettings;
  setSettings: (p: Partial<AudioSettings>) => Promise<void>;
}

/** Debug-Panel (Spec §6, Messwerte); aktualisiert sich nur, solange es geöffnet ist. */
export function initDebug(o: DebugOptions): () => void {
  const panel = $<HTMLDetailsElement>('debug');
  const body = $('debug-table').querySelector('tbody')!;
  const preroll = $<HTMLInputElement>('debug-preroll');
  preroll.checked = o.settings().preroll;
  preroll.onchange = () => void o.setSettings({ preroll: preroll.checked });

  const update = async () => {
    if (!panel.open) return;
    const stats = await o.stats();
    body.replaceChildren(
      ...o.peers().map((p) => {
        const tr = document.createElement('tr');
        const name = document.createElement('td');
        name.textContent = p.name || 'Unbekannt';
        tr.append(name);
        for (const k of COLUMNS) {
          const td = document.createElement('td');
          td.dataset.k = k;
          td.textContent = cell(k, stats[p.peerId]?.[k] ?? null);
          tr.append(td);
        }
        const play = document.createElement('td');
        play.dataset.k = 'playback';
        play.textContent = playbackText(playbackOf(p.peerId));
        tr.append(play);
        return tr;
      }),
    );
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
    $('debug-output').textContent = outputText(devices);
    $('debug-vad').textContent = `Eigene Sprachwahrscheinlichkeit: ${fmt.format(o.activity().vad)}`;
  };
  initScreenProbe();
  panel.ontoggle = () => void update();
  const timer = setInterval(() => void update(), 1000);
  return () => clearInterval(timer);
}
