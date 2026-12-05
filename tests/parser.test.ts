import { describe, expect, it } from 'vitest';
import { describeOrder, parseOrder } from '../src/shared/parser.js';

describe('Mandatory parser unit tests (Section 12)', () => {
  it('passes: kopi c kosong', () => {
    const res = parseOrder('kopi c kosong');
    expect(res).not.toBeNull();
    expect(res?.canonical).toBe('Kopi-C kosong');
    expect(describeOrder(res!)).toBe('coffee, evaporated milk, no added sugar');
  });

  it('passes: kopi see ko song', () => {
    const res = parseOrder('kopi see ko song');
    expect(res).not.toBeNull();
    expect(res?.canonical).toBe('Kopi-C kosong');
  });

  it('passes: kopi c kosong please', () => {
    const res = parseOrder('kopi c kosong please');
    expect(res).not.toBeNull();
    expect(res?.canonical).toBe('Kopi-C kosong');
  });

  it('rejects: kopi c kosong siew dai', () => {
    expect(parseOrder('kopi c kosong siew dai')).toBeNull();
  });

  it('rejects: what does kopi c kosong mean', () => {
    expect(parseOrder('what does kopi c kosong mean')).toBeNull();
  });

  it("rejects: i don't want kopi c kosong", () => {
    expect(parseOrder("i don't want kopi c kosong")).toBeNull();
  });

  it('rejects: kopi o c', () => {
    expect(parseOrder('kopi o c')).toBeNull();
  });
});

describe('Additional checked menu, aliases, fillers, ordering, and descriptions', () => {
  it('handles filler words from Section 5 and Clarification #5', () => {
    const res = parseOrder('can i have one cup kopi c kosong');
    expect(res?.canonical).toBe('Kopi-C kosong');

    const res2 = parseOrder('ok uncle, give me a copy see ko song lah, thank you!');
    expect(res2?.canonical).toBe('Kopi-C kosong');

    const res3 = parseOrder('okay boss, then one teh-c siu dai beng thanks');
    expect(res3?.canonical).toBe('Teh-C siew dai peng');
  });

  it('handles speech recognition alias "copy" -> "kopi" and all other aliases', () => {
    expect(parseOrder('copy c')?.canonical).toBe('Kopi-C');
    expect(parseOrder('copy oh')?.canonical).toBe('Kopi-O');
    expect(parseOrder('tay o ga dai gao')?.canonical).toBe('Teh-O gah dai gau');
    expect(parseOrder('kopi o kosong dilo')?.canonical).toBe('Kopi-O kosong di lo');
    expect(parseOrder('kopi o kosong dee lo')?.canonical).toBe('Kopi-O kosong di lo');
    expect(parseOrder('yuen yeung c sio dai beng')?.canonical).toBe('Yuan Yang-C siew dai peng');
  });

  it('canonicalises equivalent modifier sequences identically', () => {
    const a = parseOrder('kopi gau kosong');
    const b = parseOrder('kopi kosong gau');
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a?.canonical).toBe('Kopi kosong gau');
    expect(b?.canonical).toBe('Kopi kosong gau');
    expect(a).toEqual(b);

    const c = parseOrder('kopi-c peng siew dai');
    const d = parseOrder('kopi c siew dai peng');
    expect(c?.canonical).toBe('Kopi-C siew dai peng');
    expect(d?.canonical).toBe('Kopi-C siew dai peng');
  });

  it('generates exact Section 5 card descriptions from CHECKED_MENU', () => {
    expect(describeOrder(parseOrder('Kopi-C kosong')!)).toBe(
      'coffee, evaporated milk, no added sugar'
    );
    expect(describeOrder(parseOrder('Kopi kosong')!)).toBe(
      'coffee, condensed milk, no added sugar'
    );
    expect(describeOrder(parseOrder('Teh-C siew dai peng')!)).toBe(
      'tea, evaporated milk, less sugar, iced'
    );
    expect(describeOrder(parseOrder('Kopi-O kosong di lo')!)).toBe(
      'undiluted coffee, no milk, no added sugar'
    );
    expect(describeOrder(parseOrder('Kopi Tarik peng')!)).toBe(
      'pulled, frothy coffee, condensed milk, standard sweetness, iced'
    );
    expect(describeOrder(parseOrder('Teh Tarik po')!)).toBe(
      'weaker pulled, frothy tea, condensed milk, standard sweetness'
    );
    expect(describeOrder(parseOrder('Yuan Yang')!)).toBe(
      'coffee and tea mix, condensed milk, standard sweetness'
    );
  });

  it('rejects invalid combinations, duplicates, negations, multiple drinks, and out-of-scope drinks', () => {
    expect(parseOrder('kopi gau po')).toBeNull();
    expect(parseOrder('kopi kosong kosong')).toBeNull();
    expect(parseOrder('kopi peng peng')).toBeNull();
    expect(parseOrder('kopi c c')).toBeNull();
    expect(parseOrder('kopi o and teh o')).toBeNull();
    expect(parseOrder('kopi c kosong and teh kosong')).toBeNull();
    expect(parseOrder('do not give me kopi c kosong')).toBeNull();
    expect(parseOrder('not kopi c kosong')).toBeNull();
    expect(parseOrder('no kopi c kosong')).toBeNull();
    expect(parseOrder("i can't drink kopi c kosong")).toBeNull();
    expect(parseOrder('milo dinosaur')).toBeNull();
    expect(parseOrder('coffee with milk, but not sweet at all')).toBeNull();
    expect(parseOrder('please uncle')).toBeNull();
    expect(parseOrder('')).toBeNull();
  });

  it('does not perform unrestricted substring alias replacement', () => {
    // "stay" contains "tay" as a substring — must NOT turn into "steh" or match.
    expect(parseOrder('stay kopi')).toBeNull();
    // "photocopy" contains "copy" as a substring — must NOT match.
    expect(parseOrder('photocopy c')).toBeNull();
  });
});
