import { describe, expect, test } from 'vitest';
import { linkParts, msgTag } from './chat';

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
