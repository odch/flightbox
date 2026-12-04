import de from '../../locales/de.json';
import en from '../../locales/en.json';

const keysOf = (value: unknown, prefix = ''): string[] =>
  value !== null && typeof value === 'object'
    ? Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => keysOf(v, `${prefix}${k}.`))
    : [prefix.slice(0, -1)];

describe('read access translations', () => {
  it('has the same keys in German and English', () => {
    expect(keysOf((en as any).adminReadAccess)).toEqual(keysOf((de as any).adminReadAccess));
    expect(keysOf((de as any).adminReadAccess).length).toBeGreaterThan(0);
  });

  it('names the admin tab in both languages', () => {
    expect((de as any).admin.readAccess).toBe('Leserechte');
    expect((en as any).admin.readAccess).toBe('Read access');
  });

  it('uses Swiss German spelling (no sharp s)', () => {
    expect(JSON.stringify((de as any).adminReadAccess)).not.toContain('ß');
  });
});
