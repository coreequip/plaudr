import { MSG_MAX } from '../mesh/ctl';
import type { PeerView } from '../mesh/mesh';
import type { MsgBody } from '../mesh/peer-link';
import type { TransferView } from '../mesh/transfers';
import { fileEntries, filesFromClipboard, pasteName, pasteSendsFiles } from './chat-files';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export type LinkPart = { text: string } | { url: string };

const URL_RE = /https?:\/\/[^\s<>"']+/g;
/** Satzzeichen am Ende eines Links gehören meist zum Satz. */
const TRAILING = /[.,;:!?)\]}]+$/;

/** Zerlegt eine Nachricht in Text und http(s)-Links. */
export function linkParts(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(TRAILING, '');
    const start = m.index;
    if (start > last) parts.push({ text: text.slice(last, start) });
    parts.push({ url });
    last = start + url.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** Zusatz an einer Nachricht: privat an dich, privat an jemanden, sonst nichts. */
export function msgTag(m: { mine: boolean; priv: boolean; toName: string | null }): string {
  if (!m.priv) return '';
  return m.mine ? `nur an ${m.toName ?? 'Unbekannt'}` : 'nur an dich';
}

export interface ChatOptions {
  /** Sendet an alle (null) oder einen; liefert, wer sie bekommen hat. */
  send(text: string, to: string | null): string[];
  /** In der App: öffnet einen Link im Standardbrowser. Ohne (Browser) öffnet der Link einen neuen Tab. */
  openLink?: (url: string) => void;
  /** Bietet Dateien an alle (null) oder einen an; false, wenn sie niemand empfangen kann. */
  sendFiles(files: File[], to: string | null): boolean;
  transferAction(id: string, a: 'accept' | 'decline' | 'cancel'): void;
  /** Speichern-Dialog (App) bzw. Download (Browser); der Name ist nur ein Vorschlag. */
  save(name: string, blob: Blob): void;
  /** Annehmen schreibt direkt in eine Datei (Download-Ordner bzw. Speichern-Dialog), nicht in den Speicher. */
  toDisk(): boolean;
}

export interface Chat {
  received(from: PeerView | undefined, m: MsgBody): void;
  /** Teilnehmerliste geändert: Empfängerauswahl nachziehen. */
  peersChanged(peers: PeerView[]): void;
  /** Nachrichten öffnen, an diese Person schreiben. */
  writeTo(peerId: string): void;
  /** Legt den Eintrag einer Übertragung an oder aktualisiert ihn; neue eingehende zählen als ungelesen. */
  transfer(v: TransferView): void;
  /** Hinweiszeile im Verlauf. */
  notice(text: string): void;
  /** Beim Verlassen: Vorschauen freigeben. */
  dispose(): void;
}

const NOBODY = 'Die Nachricht hat niemand bekommen.';
const NOBODY_FILE = 'Die Datei kann niemand empfangen.';

/** Beschriftung von Empfänger-Knopf und Eingabefeld: an alle oder nur an eine Person. */
export function recipientText(name: string | null): { button: string; placeholder: string } {
  return name === null
    ? { button: 'Empfänger: alle', placeholder: 'Nachricht an alle' }
    : { button: `Empfänger: nur ${name}`, placeholder: `Nachricht nur an ${name}` };
}

/** Schließt das Empfänger-Menü bei Klick daneben oder Escape; einmal je Seite, nicht je Gespräch. */
let closeMenu: (() => void) | null = null;
let menuGuard = false;
function guardMenu(): void {
  if (menuGuard) return;
  menuGuard = true;
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as Element | null;
    if (!t?.closest('#chat-to-menu, #chat-to')) closeMenu?.();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu?.();
  });
}

/** Kurznachrichten im Gespräch (Spec §14.4): flüchtig, an alle oder eine Person; ein Tab statt der Teilnehmerkarten. */
export function initChat(o: ChatOptions): Chat {
  const body = $('call');
  // Ab 760 px stehen die Nachrichten neben den Teilnehmern (style.css) und gelten als gelesen.
  const wide = matchMedia('(min-width: 760px)');
  const toggle = $('chat-toggle');
  const list = $('chat-list');
  const empty = $('chat-empty');
  const unread = $('chat-unread');
  const form = $<HTMLFormElement>('chat-form');
  const to = $<HTMLButtonElement>('chat-to');
  const menu = $('chat-to-menu');
  const input = $<HTMLInputElement>('chat-text');
  const error = $('chat-error');
  input.maxLength = MSG_MAX;
  list.replaceChildren();
  empty.hidden = false;
  let count = 0;
  let peers: PeerView[] = [];
  let target: string | null = null;
  const nameOf = (id: string) => peers.find((p) => p.peerId === id)?.name || 'Unbekannt';
  const isOpen = () => wide.matches || body.classList.contains('chat-open');

  const showUnread = () => {
    unread.textContent = String(count);
    unread.hidden = count === 0;
    toggle.setAttribute('aria-label', count ? `Nachrichten, ${count} ungelesen` : 'Nachrichten');
  };
  const setOpen = (open: boolean) => {
    body.classList.toggle('chat-open', open);
    toggle.setAttribute('aria-pressed', String(open));
    toggle.title = open ? 'Zurück zu den Teilnehmern' : 'Nachrichten';
    if (open) count = 0;
    showUnread();
    if (!open) closeMenu?.();
  };
  const setTarget = (id: string | null) => {
    target = id;
    const t = recipientText(id === null ? null : nameOf(id));
    to.dataset.to = id ?? '';
    to.classList.toggle('chosen', id !== null);
    to.setAttribute('aria-label', t.button);
    to.title = t.button;
    input.placeholder = t.placeholder;
  };
  const renderMenu = () => {
    const label = el('span', 'section-label', 'SENDEN AN');
    const items = [{ id: null as string | null, name: 'Alle im Raum', mark: '*' }, ...peers.map((p) => ({ id: p.peerId as string | null, name: p.name || 'Unbekannt', mark: '' }))];
    menu.replaceChildren(
      label,
      ...items.map((it) => {
        const b = el('button', 'chat-to-item');
        b.type = 'button';
        b.setAttribute('role', 'menuitemradio');
        b.setAttribute('aria-checked', String(it.id === target));
        if (it.id) b.dataset.peer = it.id;
        b.append(el('span', 'avatar mini', it.mark || (it.name.trim()[0] ?? '?').toUpperCase()), el('span', 'chat-to-name', it.name));
        b.onclick = () => {
          setTarget(it.id);
          closeMenu?.();
          input.focus();
        };
        return b;
      }),
    );
  };
  closeMenu = () => {
    menu.hidden = true;
    to.setAttribute('aria-expanded', 'false');
  };
  guardMenu();
  to.onclick = () => {
    if (!menu.hidden) return closeMenu?.();
    renderMenu();
    menu.hidden = false;
    to.setAttribute('aria-expanded', 'true');
    menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  };
  toggle.onclick = () => setOpen(!body.classList.contains('chat-open'));
  wide.onchange = () => {
    if (!isOpen()) return;
    count = 0;
    showUnread();
  };
  setOpen(false);
  setTarget(null);
  const showError = (t: string | null) => {
    error.textContent = t ?? '';
    error.hidden = !t;
  };

  /** Eintrag mit Kopf (Name, Zeit, Zusatz), wie bei Kurznachrichten. */
  const entry = (who: string, tag: string, mine: boolean) => {
    const li = document.createElement('li');
    li.className = mine ? 'msg mine' : 'msg';
    const head = document.createElement('div');
    head.className = 'msg-head';
    const name = document.createElement('span');
    name.className = 'msg-name';
    name.textContent = who;
    const time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    head.append(name, time);
    if (tag) {
      const t = document.createElement('span');
      t.className = 'msg-tag';
      t.textContent = tag;
      head.append(t);
    }
    li.append(head);
    return { li, head };
  };
  const show = (li: HTMLLIElement) => {
    list.append(li);
    empty.hidden = true;
    li.scrollIntoView({ block: 'nearest' });
  };
  const unseen = () => {
    if (isOpen()) return;
    count++;
    showUnread();
  };

  const add = (who: string, text: string, tag: string, mine: boolean) => {
    const { li, head } = entry(who, tag, mine);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'msg-copy';
    copy.textContent = 'Kopieren';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = 'Kopiert';
      } catch {
        copy.textContent = 'Nicht kopiert';
      }
      setTimeout(() => (copy.textContent = 'Kopieren'), 1500);
    };
    head.append(copy);
    const body = document.createElement('p');
    body.className = 'msg-text';
    for (const part of linkParts(text)) {
      if ('text' in part) {
        body.append(part.text);
        continue;
      }
      const a = document.createElement('a');
      a.href = part.url;
      a.textContent = part.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const open = o.openLink;
      if (open) {
        a.onclick = (e) => {
          e.preventDefault();
          open(part.url);
        };
      }
      body.append(a);
    }
    li.append(body);
    // Ohne Maus gibt es kein Darüberfahren: Ein Tippen auf die Nachricht zeigt „Kopieren“, ein zweites blendet es aus.
    li.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'mouse' || (e.target as Element).closest('a, button')) return;
      const on = !li.classList.contains('tapped');
      for (const m of list.querySelectorAll('.msg.tapped')) m.classList.remove('tapped');
      li.classList.toggle('tapped', on);
    });
    show(li);
  };

  // Dateien: Büroklammer, Einfügen und Ablegen auf dem Chat-Bereich.
  const files = fileEntries({ nameOf, action: (id, a) => o.transferAction(id, a), save: (n, b) => o.save(n, b), toDisk: () => o.toDisk() });
  const sendFiles = (fs: File[]) => {
    if (fs.length === 0) return;
    showError(o.sendFiles(fs, target) ? null : NOBODY_FILE);
  };
  const attach = $<HTMLButtonElement>('chat-attach');
  const picker = $<HTMLInputElement>('chat-file');
  attach.onclick = () => picker.click();
  picker.onchange = () => {
    sendFiles([...(picker.files ?? [])]);
    picker.value = '';
  };
  input.onpaste = (e) => {
    const got = filesFromClipboard(e.clipboardData);
    if (got.length === 0) return;
    // Mit echtem Text dabei (etwa aus einer Webseite kopiert) wird wie bisher der Text eingefügt, nichts gesendet.
    if (!pasteSendsFiles(e.clipboardData?.getData('text/plain') ?? '', got.map((f) => f.name))) return;
    e.preventDefault();
    const now = new Date();
    sendFiles(got.map((f) => {
      const n = pasteName(f, now);
      return n === f.name ? f : new File([f], n, { type: f.type });
    }));
  };
  const area = $('chat');
  const drop = $('chat-drop');
  drop.hidden = true;
  const dragsFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') === true;
  area.ondragenter = area.ondragover = (e) => {
    if (!dragsFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    drop.hidden = false;
  };
  area.ondragleave = (e) => {
    if (!area.contains(e.relatedTarget as Node | null)) drop.hidden = true;
  };
  area.ondrop = (e) => {
    drop.hidden = true;
    if (!dragsFiles(e)) return;
    e.preventDefault();
    const dt = e.dataTransfer;
    if (!dt) return;
    // Ordner kommen als File ohne Inhalt an und scheiterten beim Lesen; nur echte Dateien senden.
    const items = [...dt.items].filter((i) => i.kind === 'file');
    const files: File[] = [];
    let folders = 0;
    if (items.length > 0 && typeof items[0].webkitGetAsEntry === 'function') {
      for (const i of items) {
        const f = i.getAsFile();
        if (i.webkitGetAsEntry()?.isDirectory) folders++;
        else if (f) files.push(f);
      }
    } else {
      for (const f of dt.files) {
        if (f.size === 0 && f.type === '') folders++;
        else files.push(f);
      }
    }
    if (folders > 0) show(el('li', 'msg-notice', 'Ordner können nicht gesendet werden.'));
    if (files.length > 0) sendFiles(files);
  };

  form.onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const got = o.send(text, target);
    if (got.length === 0) return showError(NOBODY);
    showError(null);
    add('du', text, msgTag({ mine: true, priv: target !== null, toName: target && nameOf(target) }), true);
    input.value = '';
  };

  return {
    received(from, m) {
      add(from?.name || 'Unbekannt', m.text, msgTag({ mine: false, priv: m.priv, toName: null }), false);
      unseen();
    },
    transfer(v) {
      const mine = v.dir === 'out';
      const fresh = files.show(v, () => {
        const who = mine ? 'du' : nameOf(v.peers[0] ?? '');
        const toName = mine && v.priv ? nameOf(v.peers[0] ?? '') : null;
        const { li } = entry(who, msgTag({ mine, priv: v.priv, toName }), mine);
        show(li);
        return li;
      });
      if (fresh && !mine) unseen();
    },
    notice(text) {
      const li = el('li', 'msg-notice', text);
      show(li);
    },
    dispose() {
      files.dispose();
    },
    peersChanged(next) {
      peers = next;
      // Ist die gewählte Person gegangen, geht die nächste Nachricht an alle; ein neuer Name wird übernommen.
      setTarget(target !== null && next.some((p) => p.peerId === target) ? target : null);
      if (!menu.hidden) renderMenu();
    },
    writeTo(peerId) {
      setOpen(true);
      if (peers.some((p) => p.peerId === peerId)) setTarget(peerId);
      input.focus();
    },
  };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
