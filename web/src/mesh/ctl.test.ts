import { describe, expect, test } from 'vitest';
import { encodeCtl, parseCtl } from './ctl';

describe('parseCtl', () => {
  test('liest die Bildschirmfreigabe; fehlt sie oder ist sie kein true, teilt niemand', () => {
    expect(parseCtl('{"type":"state","muted":false,"screen":true}')).toEqual({ type: 'state', muted: false, afk: false, screen: true });
    expect(parseCtl('{"type":"state","muted":false,"screen":1}')).toMatchObject({ screen: false });
  });
  test('schickt screen nur, wenn wahr', () => {
    expect(encodeCtl({ type: 'state', muted: false, afk: false, screen: false })).not.toContain('screen');
    expect(encodeCtl({ type: 'state', muted: false, afk: false, screen: true })).toContain('"screen":true');
  });
  test('liest eine gültige state-Nachricht', () => {
    expect(parseCtl('{"type":"state","muted":true}')).toEqual({ type: 'state', muted: true, afk: false, screen: false });
    expect(parseCtl('{"type":"state","muted":false}')).toEqual({ type: 'state', muted: false, afk: false, screen: false });
  });
  test('liest abwesend; fehlt es oder ist es kein Boolean, gilt anwesend', () => {
    expect(parseCtl('{"type":"state","muted":true,"afk":true}')).toEqual({ type: 'state', muted: true, afk: true, screen: false });
    expect(parseCtl('{"type":"state","muted":true,"afk":"ja"}')).toEqual({ type: 'state', muted: true, afk: false, screen: false });
  });
  test.each([
    ['kein JSON', 'kein json'],
    ['muted kein Boolean', '{"type":"state","muted":"ja"}'],
    ['unbekannter Typ', '{"type":"x"}'],
    ['null', 'null'],
    ['Zahl', 42],
    ['ArrayBuffer', new ArrayBuffer(8)],
    ['zu langer String', 'x'.repeat(20_000)],
    ['zu lang trotz gültigem JSON', '{"type":"state","muted":true,"x":"' + 'a'.repeat(20_000) + '"}'],
    ['msg ohne Text', '{"type":"msg","id":"a"}'],
    ['msg mit leerem Text', '{"type":"msg","id":"a","text":""}'],
    ['msg mit zu langem Text', '{"type":"msg","id":"a","text":"' + 'a'.repeat(2001) + '"}'],
    ['msg ohne id', '{"type":"msg","text":"hi"}'],
    ['msg mit zu langer id', '{"type":"msg","id":"' + 'a'.repeat(33) + '","text":"hi"}'],
    ['undefined', undefined],
  ])('gibt null für %s', (_n, input) => {
    expect(parseCtl(input)).toBeNull();
  });
  test('liest eine Kurznachricht, privat nur bei true', () => {
    expect(parseCtl('{"type":"msg","id":"x1","text":"Hallo"}')).toEqual({ type: 'msg', id: 'x1', text: 'Hallo', priv: false });
    expect(parseCtl('{"type":"msg","id":"x1","text":"Hallo","priv":true}')).toEqual({ type: 'msg', id: 'x1', text: 'Hallo', priv: true });
    expect(parseCtl(encodeCtl({ type: 'msg', id: 'x2', text: 'ä'.repeat(2000), priv: true }))).toEqual({ type: 'msg', id: 'x2', text: 'ä'.repeat(2000), priv: true });
  });
  test('encodeCtl und parseCtl sind zueinander passend', () => {
    expect(parseCtl(encodeCtl({ type: 'state', muted: true, afk: true, screen: false }))).toEqual({ type: 'state', muted: true, afk: true, screen: false });
  });
});

describe('Dateitransfer', () => {
  test('file-offer wird gelesen und geschrieben', () => {
    const m = { type: 'file-offer', id: 'abcDEF123_-xyz00', name: 'a.zip', size: 12, mime: 'application/zip', priv: false } as const;
    expect(parseCtl(encodeCtl(m))).toEqual(m);
  });
  test('file-offer: kaputte Felder werden verworfen', () => {
    const ok = { type: 'file-offer', id: 'x1', name: 'a', size: 1, mime: '', priv: false };
    for (const bad of [{ size: -1 }, { size: 1.5 }, { size: 2 ** 53 }, { name: '' }, { name: 'a'.repeat(256) }, { id: '' }, { id: 'a/b' }, { id: 'a'.repeat(33) }, { mime: 'x'.repeat(128) }])
      expect(parseCtl(JSON.stringify({ ...ok, ...bad }))).toBeNull();
    expect(parseCtl(JSON.stringify(ok))).toEqual({ ...ok, mime: 'application/octet-stream' });
  });
  test('file-accept und file-cancel', () => {
    expect(parseCtl('{"type":"file-accept","id":"x1"}')).toEqual({ type: 'file-accept', id: 'x1' });
    expect(parseCtl('{"type":"file-cancel","id":"x1"}')).toEqual({ type: 'file-cancel', id: 'x1' });
    expect(parseCtl('{"type":"file-accept"}')).toBeNull();
  });
  test('file-pause und file-resume: gleiche Regeln für die id wie file-accept', () => {
    for (const type of ['file-pause', 'file-resume'] as const) {
      expect(parseCtl(encodeCtl({ type, id: 'abc_-9' }))).toEqual({ type, id: 'abc_-9' });
      for (const id of ['', 'a/b', 'a'.repeat(33), 7]) expect(parseCtl(JSON.stringify({ type, id }))).toBeNull();
      expect(parseCtl(JSON.stringify({ type }))).toBeNull();
    }
  });
});
