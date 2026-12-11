import { MSG_MAX } from '../mesh/ctl';
import type { PeerView } from '../mesh/mesh';
import type { MsgBody } from '../mesh/peer-link';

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
}

export interface Chat {
  received(from: PeerView | undefined, m: MsgBody): void;
  /** Teilnehmerliste geändert: Empfängerauswahl nachziehen. */
  peersChanged(peers: PeerView[]): void;
  /** Leiste öffnen, an diese Person schreiben. */
  writeTo(peerId: string): void;
}

const NOBODY = 'Die Nachricht hat niemand bekommen.';

/** Kurznachrichten im Gespräch (Spec §14.4): flüchtig, an alle oder eine Person. */
export function initChat(o: ChatOptions): Chat {
  const box = $<HTMLDetailsElement>('chat');
  const list = $('chat-list');
  const empty = $('chat-empty');
  const unread = $('chat-unread');
  const form = $<HTMLFormElement>('chat-form');
  const to = $<HTMLSelectElement>('chat-to');
  const input = $<HTMLInputElement>('chat-text');
  const error = $('chat-error');
  input.maxLength = MSG_MAX;
  list.replaceChildren();
  empty.hidden = false;
  box.open = false;
  let count = 0;
  let peers: PeerView[] = [];
  const nameOf = (id: string) => peers.find((p) => p.peerId === id)?.name || 'Unbekannt';

  const showUnread = () => {
    unread.textContent = String(count);
    unread.hidden = count === 0;
  };
  box.ontoggle = () => {
    if (!box.open) return;
    count = 0;
    showUnread();
  };
  const showError = (t: string | null) => {
    error.textContent = t ?? '';
    error.hidden = !t;
  };

  const add = (who: string, text: string, tag: string, mine: boolean) => {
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
    li.append(head, body);
    // Ohne Maus gibt es kein Darüberfahren: Ein Tippen auf die Nachricht zeigt „Kopieren“, ein zweites blendet es aus.
    li.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'mouse' || (e.target as Element).closest('a, button')) return;
      const on = !li.classList.contains('tapped');
      for (const m of list.querySelectorAll('.msg.tapped')) m.classList.remove('tapped');
      li.classList.toggle('tapped', on);
    });
    list.append(li);
    empty.hidden = true;
    li.scrollIntoView({ block: 'nearest' });
  };

  form.onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const target = to.value || null;
    const got = o.send(text, target);
    if (got.length === 0) return showError(NOBODY);
    showError(null);
    add('du', text, msgTag({ mine: true, priv: target !== null, toName: target && nameOf(target) }), true);
    input.value = '';
  };

  return {
    received(from, m) {
      add(from?.name || 'Unbekannt', m.text, msgTag({ mine: false, priv: m.priv, toName: null }), false);
      if (!box.open) {
        count++;
        showUnread();
      }
    },
    peersChanged(next) {
      peers = next;
      const chosen = to.value;
      const opts = [new Option('Alle', ''), ...next.map((p) => new Option(p.name || 'Unbekannt', p.peerId))];
      to.replaceChildren(...opts);
      // Ist die gewählte Person gegangen, geht die nächste Nachricht an alle.
      to.value = next.some((p) => p.peerId === chosen) ? chosen : '';
    },
    writeTo(peerId) {
      box.open = true;
      if ([...to.options].some((x) => x.value === peerId)) to.value = peerId;
      input.focus();
    },
  };
}
