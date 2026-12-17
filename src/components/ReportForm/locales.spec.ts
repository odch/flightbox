import de from '../../locales/de.json';
import en from '../../locales/en.json';

const reportOf = (locale: any) => locale.report;
const failureOf = (locale: any) => (locale.report || {}).failure;

describe('report form translations', () => {
  it('has the failure texts in German', () => {
    expect(failureOf(de)).toEqual({
      forbidden: 'Nur Administratoren können Berichte erstellen.',
      invalidDate: 'Für diesen Zeitraum kann kein Bericht erstellt werden.',
      invalidMovements: 'Einige Bewegungen können nicht in den Bericht übernommen werden. '
        + 'Bitte korrigieren Sie die Bewegungen mit diesen Referenznummern: {{references}}',
      invalidMovementsUnnamed: 'Einige Bewegungen können nicht in den Bericht übernommen werden. '
        + 'Bitte korrigieren Sie die Bewegungen dieses Zeitraums.',
      failed: 'Der Bericht konnte nicht erstellt werden. Bitte versuchen Sie es erneut.',
    });
  });

  it('has the failure texts in English', () => {
    expect(failureOf(en)).toEqual({
      forbidden: 'Only administrators can create reports.',
      invalidDate: 'No report can be created for this period.',
      invalidMovements: 'Some movements cannot be included in the report. '
        + 'Please correct the movements with these reference numbers: {{references}}',
      invalidMovementsUnnamed: 'Some movements cannot be included in the report. '
        + 'Please correct the movements of this period.',
      failed: 'The report could not be created. Please try again.',
    });
  });

  it('has the same keys in German and English', () => {
    expect(Object.keys(failureOf(en))).toEqual(Object.keys(failureOf(de)));
    expect(Object.keys(reportOf(en))).toEqual(Object.keys(reportOf(de)));
  });

  it('keeps the texts the form already had', () => {
    [de, en].forEach(locale => {
      expect(Object.keys(reportOf(locale))).toEqual(['year', 'month', 'delimiter', 'format', 'failure']);
    });
    expect(reportOf(de)).toEqual(expect.objectContaining({
      year: 'Jahr', month: 'Monat', delimiter: 'Trennzeichen', format: 'Format',
    }));
  });

  it('uses Swiss German spelling (no sharp s)', () => {
    expect(JSON.stringify(failureOf(de))).not.toContain('ß');
  });
});
