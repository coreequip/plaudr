/** Dateien im Chat (Entwurf Dateitransfer, Stufen 1 und 2): Einträge mit Vorschau, Fortschritt und Knöpfen, Großansicht. */
import { IMAGE_MIMES, extFor, formatSize, memoryVerdict, pastedName } from '../mesh/file-transfer';
import type { TransferView } from '../mesh/transfers';

export type EntryAction = 'accept' | 'decline' | 'cancel' | 'save';

/** Dateien aus Zwischenablage oder Ablage; leer, wenn nur Text darin ist. */
export function filesFromClipboard(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const files: File[] = [];
  for (const it of Array.from(dt.items)) {
    if (it.kind !== 'file') continue;
    const f = it.getAsFile();
    if (f) files.push(f);
  }
  return files;
}

/** Alles empfangen, das Datei-Ziel wird noch geschlossen: Abbrechen greift nicht mehr. */
function closing(v: TransferView): boolean {
  return v.dir === 'in' && v.state === 'running' && v.size > 0 && v.done === v.size;
}

function percent(v: TransferView): number {
  const total = v.dir === 'out' ? v.size * v.peers.length : v.size;
  return total > 0 ? Math.min(100, Math.floor((v.done / total) * 100)) : 0;
}

/** Zustandszeile am Eintrag; beim Senden an alle steht statt der Größe die Zahl der Empfänger. */
export function transferLabel(v: TransferView, nameOf: (id: string) => string): string {
  const head = v.dir === 'out' && !v.priv ? `an ${v.peers.length}` : formatSize(v.size);
  switch (v.state) {
    case 'offered': return head;
    case 'waiting': return v.priv ? `${head} · wartet auf ${nameOf(v.peers[0] ?? '')}` : `${head} · wartet`;
    case 'running': return closing(v) ? `${head} · wird gespeichert …` : `${head} · ${percent(v)} %`;
    case 'done':
      if (v.dir === 'out') return `${head} · gesendet`;
      // Im Browser ist savedAs nur der gewählte Name (ohne Ordner): dann kein Ort.
      if (v.savedAs) return v.savedAs.includes('/') ? `${head} · gespeichert in ${v.savedAs}` : `${head} · gespeichert`;
      return head;
    case 'declined': return 'abgelehnt';
    case 'cancelled': return v.reason ?? 'abgebrochen';
    // Bricht der Absender ab, kann das beim Empfänger auch als unvollständig ankommen.
    case 'incomplete': return 'unvollständig';
    case 'expired': return 'verfallen';
  }
}

/** toDisk: Die Plattform kann direkt in eine Datei schreiben (openSink); dann gilt die Speichergrenze nicht. */
export function entryActions(v: TransferView, toDisk = false): EntryAction[] {
  switch (v.state) {
    case 'offered': return !toDisk && memoryVerdict(v.size) === 'too-big' ? ['decline'] : ['accept', 'decline'];
    case 'waiting': return ['cancel'];
    case 'running': return closing(v) ? [] : ['cancel'];
    case 'done': return v.savedAs ? [] : ['save'];
    default: return [];
  }
}

export function offerWarning(size: number, toDisk = false): string | null {
  if (toDisk) return null;
  switch (memoryVerdict(size)) {
    case 'warn': return 'Bleibt im Arbeitsspeicher.';
    case 'too-big': return 'Zu groß für diesen Browser.';
    default: return null;
  }
}

/** Hinweis für Teilnehmer ohne Fähigkeit file; null, wenn es keine gibt. */
export function incapableNotice(names: string[]): string | null {
  if (names.length === 0) return null;
  return `${names.join(', ')} ${names.length === 1 ? 'bekommt' : 'bekommen'} keine Dateien (ältere Version)`;
}

/**
 * Einfügen mit Dateien und Text: Ist der Text nur Beiwerk (leer, eine einzelne http(s)-URL wie bei „Bild kopieren“
 * in Safari/Firefox, oder die Dateinamen wie bei einer Finder-Kopie), gehen die Dateien raus. Echter Text (etwa
 * eine Auswahl aus Word oder einer Webseite) wird eingefügt, gesendet wird dann nichts.
 */
export function pasteSendsFiles(text: string, fileNames: string[]): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^https?:\/\/\S+$/i.test(t)) return true;
  return t.split(/\r?\n/).every((line) => fileNames.includes(line.trim()));
}

/** Eingefügte Dateien heißen in der Zwischenablage meist nur „image.png“: Dann gilt der Name als fehlend. */
export function pasteName(f: { name: string; type: string }, now: Date): string {
  return !f.name || /^image\.\w+$/.test(f.name) ? pastedName(now, f.type) : f.name;
}

/** Vorschlag beim Speichern: Bei einem dekodierten Bild passt die Endung zum MIME. */
export function saveName(name: string, mime: string, decoded: boolean): string {
  const ext = decoded ? extFor(mime) : null;
  if (!ext) return name;
  const ok = ext === 'jpg' ? ['jpg', 'jpeg'] : [ext];
  const has = name.toLowerCase().match(/\.(\w+)$/)?.[1];
  return has && ok.includes(has) ? name : `${name}.${ext}`;
}

// --- DOM ---

const ACTION_TEXT: Record<EntryAction, string> = { accept: 'Annehmen', decline: 'Ablehnen', cancel: 'Abbrechen', save: 'Speichern' };
const FINAL = ['done', 'declined', 'cancelled', 'incomplete', 'expired'];

/** Großansicht: ein gemeinsames Element; schließt per Klick daneben oder Escape. */
let closeLightbox: (() => void) | null = null;
let lightboxGuard = false;
export function showLightbox(url: string, save: () => void, from: HTMLElement): void {
  const box = document.getElementById('chat-lightbox') as HTMLElement;
  const img = box.querySelector('img') as HTMLImageElement;
  const btn = box.querySelector('button') as HTMLButtonElement;
  closeLightbox = () => {
    box.hidden = true;
    img.removeAttribute('src');
    closeLightbox = null;
    // Zurück zum Vorschaubild, sofern es noch im Verlauf steht.
    if (from.isConnected) from.focus();
  };
  if (!lightboxGuard) {
    lightboxGuard = true;
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeLightbox?.();
    });
  }
  box.onclick = (e) => {
    if (e.target === box) closeLightbox?.();
  };
  btn.onclick = save;
  img.src = url;
  box.hidden = false;
  btn.focus();
}

type Entry = {
  li: HTMLLIElement;
  file: HTMLElement;
  preview: HTMLElement;
  warn: HTMLElement;
  bar: HTMLElement;
  fill: HTMLElement;
  label: HTMLElement;
  acts: HTMLElement;
  actsKey: string;
  state: string;
  tried: boolean;
  decoded: boolean;
  url: string | null;
  v: TransferView;
};

export interface FileEntries {
  /** Legt den Eintrag an (create liefert das leere li) oder aktualisiert ihn; true, wenn er neu ist. */
  show(v: TransferView, create: () => HTMLLIElement): boolean;
  /** Gibt Vorschauen frei und schließt die Großansicht. */
  dispose(): void;
}

export function fileEntries(o: {
  nameOf: (id: string) => string;
  action: (id: string, a: 'accept' | 'decline' | 'cancel') => void;
  save: (name: string, blob: Blob) => void;
  /** Annehmen schreibt direkt in eine Datei (Plattform mit openSink). */
  toDisk: () => boolean;
}): FileEntries {
  const entries = new Map<string, Entry>();
  // Fortschritt kommt je 64-KB-Block: Zwischenstände gesammelt einmal je Bild zeichnen, Zustandswechsel sofort.
  const pending = new Map<string, TransferView>();
  let frame = 0;
  let disposed = false;

  const saveEntry = (e: Entry) => {
    if (e.v.blob) o.save(saveName(e.v.name, e.v.mime, e.decoded), e.v.blob);
  };

  const tryPreview = (e: Entry) => {
    const v = e.v;
    if (e.tried || !v.blob || !(v.auto || IMAGE_MIMES.includes(v.mime))) return;
    e.tried = true;
    const url = URL.createObjectURL(v.blob);
    e.url = url;
    const img = new Image();
    img.className = 'file-preview';
    img.alt = v.name;
    img.src = url;
    // Nur was wirklich dekodiert, wird als Bild gezeigt; sonst bleibt es eine Datei mit „Speichern“.
    img.decode().then(
      () => {
        if (disposed || e.url !== url) return;
        e.decoded = true;
        img.tabIndex = 0;
        img.onclick = () => showLightbox(url, () => saveEntry(e), img);
        img.onkeydown = (k) => {
          if (k.key !== 'Enter' && k.key !== ' ') return;
          k.preventDefault();
          showLightbox(url, () => saveEntry(e), img);
        };
        e.preview.replaceChildren(img);
        e.preview.hidden = false;
        e.file.hidden = true;
        e.li.dataset.preview = 'shown';
      },
      () => {
        if (e.url !== url) return;
        URL.revokeObjectURL(url);
        e.url = null;
        // Ausgang der Vorschau am Eintrag ablesbar (auch für Tests), sonst ändert sich hier nichts sichtbar.
        e.li.dataset.preview = 'none';
      },
    );
  };

  const render = (e: Entry) => {
    const v = e.v;
    e.state = v.state;
    tryPreview(e);
    const toDisk = o.toDisk();
    const w = v.dir === 'in' && v.state === 'offered' ? offerWarning(v.size, toDisk) : null;
    e.warn.textContent = w ?? '';
    e.warn.hidden = !w;
    const running = v.state === 'running';
    e.bar.hidden = !running;
    if (running) {
      const total = v.dir === 'out' ? v.size * v.peers.length : v.size;
      e.fill.style.width = `${total > 0 ? Math.min(100, (v.done / total) * 100) : 0}%`;
    }
    e.label.textContent = transferLabel(v, o.nameOf);
    e.li.dataset.state = v.state;
    const acts = entryActions(v, toDisk);
    const key = acts.join();
    if (key === e.actsKey) return;
    e.actsKey = key;
    e.acts.replaceChildren(
      ...acts.map((a) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'file-act';
        b.dataset.act = a;
        b.textContent = ACTION_TEXT[a];
        b.onclick = () => (a === 'save' ? saveEntry(e) : o.action(v.id, a));
        return b;
      }),
    );
  };

  const flush = () => {
    frame = 0;
    for (const [id, v] of pending) {
      const e = entries.get(id);
      if (e) {
        e.v = v;
        render(e);
      }
    }
    pending.clear();
  };

  return {
    show(v, create) {
      if (disposed) return false;
      const known = entries.get(v.id);
      if (known) {
        if (v.state === known.state && !FINAL.includes(v.state)) {
          pending.set(v.id, v);
          frame ||= requestAnimationFrame(flush);
          return false;
        }
        pending.delete(v.id);
        known.v = v;
        render(known);
        return false;
      }
      const li = create();
      li.classList.add('file');
      li.dataset.transfer = v.id;
      const div = (cls: string) => {
        const d = document.createElement('div');
        d.className = cls;
        return d;
      };
      const e: Entry = {
        li,
        file: div('file-row'),
        preview: div('file-preview-box'),
        warn: div('file-warn'),
        bar: div('file-bar'),
        fill: document.createElement('span'),
        label: div('file-label'),
        acts: div('file-acts'),
        actsKey: '',
        state: '',
        tried: false,
        decoded: false,
        url: null,
        v,
      };
      e.file.textContent = `📄 ${v.name} · ${formatSize(v.size)}`;
      e.preview.hidden = true;
      e.bar.append(e.fill);
      const foot = div('file-foot');
      foot.append(e.label, e.acts);
      li.append(e.preview, e.file, e.warn, e.bar, foot);
      entries.set(v.id, e);
      render(e);
      return true;
    },
    dispose() {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      pending.clear();
      closeLightbox?.();
      for (const e of entries.values()) {
        if (e.url) URL.revokeObjectURL(e.url);
        e.url = null;
      }
      entries.clear();
    },
  };
}
