import { describe, expect, test } from 'vitest';
import { dayLabel, linkParts, msgTag, recipientText } from './chat';

describe('linkParts', () => {
  test('trennt Links vom Text, Satzzeichen am Ende gehören nicht dazu', () => {
    expect(linkParts('Schau: https://plaudr.room.ws/#abc, und http://x.de/a?b=1).')).toEqual([
      { text: 'Schau: ' },
      { url: 'https://plaudr.room.ws/#abc' },
      { text: ', und ' },
      { url: 'http://x.de/a?b=1' },
      { text: ').' },
    ]);
  });
  test('ohne Link ein Stück, andere Schemata bleiben Text', () => {
    expect(linkParts('nur Text')).toEqual([{ text: 'nur Text' }]);
    expect(linkParts('javascript:alert(1) ftp://x')).toEqual([{ text: 'javascript:alert(1) ftp://x' }]);
  });
});

describe('msgTag', () => {
  test('privat empfangen, privat gesendet, an alle', () => {
    expect(msgTag({ mine: false, priv: true, toName: null })).toBe('nur an dich');
    expect(msgTag({ mine: true, priv: true, toName: 'Bert' })).toBe('nur an Bert');
    expect(msgTag({ mine: true, priv: false, toName: null })).toBe('');
    expect(msgTag({ mine: false, priv: false, toName: null })).toBe('');
  });
});

describe('recipientText', () => {
  test('nennt im Knopf und im Feld, an wen die Nachricht geht', () => {
    expect(recipientText(null)).toEqual({ button: 'Empfänger: alle', placeholder: 'Nachricht an alle' });
    expect(recipientText('Cem')).toEqual({ button: 'Empfänger: nur Cem', placeholder: 'Nachricht nur an Cem' });
  });
});

describe('dayLabel', () => {
  test('Tag und Monat auf Deutsch', () => {
    expect(dayLabel(new Date(2026, 11, 17, 9).getTime())).toBe('Gespräch vom 17.12.');
  });
});
