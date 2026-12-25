import i18n from '../../../../i18n';
import de from '../../../../locales/de.json';
import en from '../../../../locales/en.json';

const paymentOf = (locale: any) => locale.arrival.payment;

const NEW_KEYS = [
  'loadFailed', 'retry', 'noAnswer', 'cancelFailed', 'chooseFailed', 'locked', 'alreadySettled',
  'amountDue', 'unknown', 'unknownChoice', 'feeNotComputable', 'unavailable', 'checkoutCancelled',
];

describe('arrival payment translations', () => {
  it.each(NEW_KEYS)('has the text %s in German and English', key => {
    for (const locale of [de, en]) {
      expect(typeof paymentOf(locale)[key]).toBe('string');
      expect(paymentOf(locale)[key].trim()).not.toBe('');
    }
  });

  it('has the texts in German', () => {
    expect(paymentOf(de)).toMatchObject({
      loadFailed: 'Die Zahlungsarten konnten nicht geladen werden.',
      retry: 'Erneut versuchen',
      noAnswer: 'Das Kartenlesegerät antwortet nicht. Die Zahlung wurde abgebrochen, bitte versuchen Sie es erneut.',
      cancelFailed: 'Der Abbruch konnte nicht bestätigt werden. Bitte prüfen Sie das Kartenlesegerät.',
      chooseFailed: 'Die Zahlungsart konnte nicht gespeichert werden. Bitte versuchen Sie es erneut.',
      locked: 'Diese Landung ist gesperrt, die Zahlungsart kann nicht mehr gewählt werden.',
      alreadySettled: 'Die Landetaxe ist bereits bezahlt oder ihre Zahlung vereinbart.',
      amountDue: 'Fällige Landetaxe: {{amount}}',
      unknown: 'Keine Antwort erhalten. Bitte prüfen Sie, ob das Kartenlesegerät eine Zahlung zeigt, bevor Sie erneut wählen.',
      unknownChoice: 'Keine Antwort erhalten. Die Seite zeigt, was gespeichert ist. Bitte prüfen Sie dies, bevor Sie erneut wählen.',
      feeNotComputable: 'Diese Zahlungsart ist für diese Landung zurzeit nicht möglich. Bitte wählen Sie eine andere.',
      unavailable: 'Die Landetaxe dieser Landung kann hier nicht bezahlt werden.',
      checkoutCancelled: 'Die Zahlung wurde abgebrochen. Sie können erneut eine Zahlungsart wählen.',
    });
  });

  it('has the texts in English', () => {
    expect(paymentOf(en)).toMatchObject({
      loadFailed: 'The payment options could not be loaded.',
      retry: 'Try again',
      noAnswer: 'The card reader does not answer. The payment was cancelled, please try again.',
      cancelFailed: 'The cancellation could not be confirmed. Please check the card reader.',
      chooseFailed: 'The payment method could not be saved. Please try again.',
      locked: 'This arrival is locked, its payment method can no longer be chosen.',
      alreadySettled: 'The landing fee is already paid or its payment arranged.',
      amountDue: 'Landing fee due: {{amount}}',
      unknown: 'No answer received. Please check whether the card reader shows a payment before you choose again.',
      unknownChoice: 'No answer received. The page shows what is recorded. Please check it before you choose again.',
      feeNotComputable: 'This payment method is currently not possible for this arrival. Please choose another one.',
      unavailable: 'The landing fee of this arrival cannot be paid here.',
      checkoutCancelled: 'The payment was cancelled. You can choose a payment method again.',
    });
  });

  it('puts the amount into the line of the amount due', () => {
    expect(paymentOf(de).amountDue).toContain('{{amount}}');
    expect(paymentOf(en).amountDue).toContain('{{amount}}');
  });

  it('keeps the texts the payment already had and has the same keys in both languages', () => {
    expect(Object.keys(paymentOf(en)).sort()).toEqual(Object.keys(paymentOf(de)).sort());
    expect(Object.keys(paymentOf(de))).toEqual(expect.arrayContaining(['failure', 'checkoutCta', 'invoice']));
  });

  it.each([['de', 'Direkt zahlen'], ['en', 'Pay now']])('names an online payment for TWINT only, others as before (%s)', (lng, other) => {
    const t = i18n.getFixedT(lng) as unknown as (keys: string[]) => string;
    const nameOf = (type: string) => t([`arrival.payment.checkoutTypes.${type}`, 'arrival.payment.checkoutCta']);
    expect(nameOf('twint')).toBe('TWINT');
    expect(nameOf('without_a_text')).toBe(other);
  });

  it('uses Swiss German spelling (no sharp s)', () => {
    expect(JSON.stringify(paymentOf(de))).not.toContain('ß');
  });
});
