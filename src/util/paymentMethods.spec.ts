import * as paymentMethods from './paymentMethods';
import {getLabel} from './paymentMethods';

describe('util', () => {
  describe('paymentMethods', () => {
    it('no longer decides the options or whether a fee is due (the server does)', () => {
      const exported = paymentMethods as Record<string, unknown>;
      expect(exported.getEnabledPaymentMethods).toBeUndefined();
      expect(exported.getSelectablePaymentMethods).toBeUndefined();
      expect(exported.isPaymentDue).toBeUndefined();
    });

    describe('getLabel', () => {
      const t = (key: string) => key;

      it('returns translation key for card payment', () => {
        expect(getLabel({method: 'card'}, t)).toBe('paymentMethods.card');
      });

      it('returns translation key for cash payment', () => {
        expect(getLabel({method: 'cash'}, t)).toBe('paymentMethods.cash');
      });

      it('returns translation key for twint_external payment', () => {
        expect(getLabel({method: 'twint_external'}, t)).toBe('paymentMethods.twint_external');
      });

      it('returns translation key with recipient name for invoice payment', () => {
        const result = getLabel({method: 'invoice', invoiceRecipientName: 'Müller AG'}, t);
        expect(result).toBe('paymentMethods.invoice (Müller AG)');
      });

      it('returns method value as-is for unknown payment method', () => {
        expect(getLabel({method: 'unknown_method'}, t)).toBe('unknown_method');
      });
    });
  });
});
