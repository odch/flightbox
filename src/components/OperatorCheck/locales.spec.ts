import de from '../../locales/de.json';
import en from '../../locales/en.json';

const keysOf = (value: unknown, prefix = ''): string[] =>
  value !== null && typeof value === 'object'
    ? Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => keysOf(v, `${prefix}${k}.`))
    : [prefix.slice(0, -1)];

const stringsOf = (value: unknown): string[] =>
  value !== null && typeof value === 'object'
    ? Object.values(value as Record<string, unknown>).flatMap(stringsOf)
    : typeof value === 'string' ? [value] : [];

const keyedStrings = (value: unknown, prefix = ''): Array<[string, string]> =>
  value !== null && typeof value === 'object'
    ? Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => keyedStrings(v, `${prefix}${k}.`))
    : typeof value === 'string' ? [[prefix.slice(0, -1), value]] : [];

describe('operator check translations', () => {
  it('has the same keys in German and English', () => {
    expect(keysOf((en as any).operatorCheck)).toEqual(keysOf((de as any).operatorCheck));
  });

  it('has the admin tab label in both languages, after the help page', () => {
    expect((de as any).admin.operatorCheck).toBe('Abgleich');
    expect((en as any).admin.operatorCheck).toBe('Operator check');
    for (const locale of [de, en] as any[]) {
      const keys = Object.keys(locale.admin);
      expect(keys.indexOf('operatorCheck')).toBe(keys.indexOf('helpText') + 1);
    }
  });

  it('has no API key scope for the detection job (it uses a service token)', () => {
    for (const locale of [de, en] as any[]) {
      expect(locale.apiAccess.scope.movementsDetections).toBeUndefined();
      expect(locale.apiAccess.create.exclusiveScope).toBeUndefined();
    }
  });

  it('places the operatorCheck object at the same position in both languages', () => {
    const deKeys = Object.keys(de);
    const enKeys = Object.keys(en);
    expect(deKeys.indexOf('operatorCheck')).toBe(enKeys.indexOf('operatorCheck'));
    expect(deKeys.indexOf('operatorCheck')).toBe(deKeys.indexOf('apiAccess') + 1);
  });

  it('uses Swiss German spelling (no sharp s)', () => {
    expect(JSON.stringify((de as any).operatorCheck)).not.toContain('ß');
  });

  it('does not call a touch-and-go a go-around (Durchstart means no touchdown)', () => {
    const touchAndGo: string = (de as any).operatorCheck.kind.touch_and_go;
    expect(touchAndGo.startsWith('Durchstart')).toBe(false);
    const goAroundWordings = keyedStrings(de)
      .filter(([key]) => /goAround/i.test(key))
      .map(([, text]) => text);
    expect(goAroundWordings.length).toBeGreaterThan(0);
    goAroundWordings.forEach(text => expect(touchAndGo).not.toBe(text));
  });

  it('uses the same interpolation variables in both languages', () => {
    const vars = (text: string) => (text.match(/{{\w+}}/g) || []).sort();
    const deStrings = keyedStrings((de as any).operatorCheck);
    const enStrings = new Map(keyedStrings((en as any).operatorCheck));
    deStrings.forEach(([key, text]) => {
      expect([key, vars(enStrings.get(key) || '')]).toEqual([key, vars(text)]);
    });
    expect(stringsOf((de as any).operatorCheck).length).toBe(deStrings.length);
  });
});
