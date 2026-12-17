import de from '../../locales/de.json';
import en from '../../locales/en.json';

const deleteConfirmOf = (locale: any) => locale.movement.deleteConfirm;

describe('movement delete confirmation translations', () => {
  it('has the failure texts in German', () => {
    expect(deleteConfirmOf(de).locked)
      .toBe('Die Bewegung ist gesperrt und kann nicht mehr gelöscht werden.');
    expect(deleteConfirmOf(de).failed)
      .toBe('Die Bewegung konnte nicht gelöscht werden. Bitte versuchen Sie es erneut.');
  });

  it('has the failure texts in English', () => {
    expect(deleteConfirmOf(en).locked)
      .toBe('The movement is locked and can no longer be deleted.');
    expect(deleteConfirmOf(en).failed)
      .toBe('The movement could not be deleted. Please try again.');
  });

  it('has the same keys in German and English', () => {
    expect(Object.keys(deleteConfirmOf(en))).toEqual(Object.keys(deleteConfirmOf(de)));
  });

  it('keeps the texts the dialog already had', () => {
    expect(Object.keys(deleteConfirmOf(de))).toEqual(expect.arrayContaining([
      'question', 'immatriculation', 'pilot', 'date', 'time', 'deleteButton', 'cancelButton',
      'locked', 'failed',
    ]));
  });

  it('uses Swiss German spelling (no sharp s)', () => {
    expect(JSON.stringify(deleteConfirmOf(de))).not.toContain('ß');
  });
});
