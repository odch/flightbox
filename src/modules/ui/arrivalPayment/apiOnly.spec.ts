// The landing fee payment goes through the app API only: the browser no
// longer reads or writes the card payments in the database, so the node
// can be closed for clients, and the server alone decides the options,
// records the payment method and starts terminal and checkout payments.
import * as fs from 'fs';
import * as path from 'path';

const SRC = path.join(__dirname, '..', '..', '..');

const sourcesOf = (dir: string, accept: (name: string) => boolean): string[] =>
  fs.readdirSync(path.join(SRC, dir))
    .filter((name: string) => accept(name))
    .map((name: string) => `${dir}/${name}`);

const isSpec = (name: string) => /\.spec\.[jt]sx?$/.test(name);

const PAYMENT_SOURCES = [
  ...sourcesOf('modules/ui/arrivalPayment', name => /\.tsx?$/.test(name) && !isSpec(name)),
  'containers/ArrivalFinishContainer.tsx',
  'containers/PaymentMethodContainer.tsx',
  ...sourcesOf('components/wizards/ArrivalWizard/Finish', name => /\.tsx$/.test(name) && !isSpec(name)),
];

const sourceOf = (file: string): string => fs.readFileSync(path.join(SRC, file), 'utf8');

describe('modules', () => {
  describe('ui/arrivalPayment', () => {
    describe('through the API only', () => {
      it('checks the module, both containers and the finish page', () => {
        expect(PAYMENT_SOURCES).toEqual(expect.arrayContaining([
          'modules/ui/arrivalPayment/remote.ts',
          'modules/ui/arrivalPayment/sagas.ts',
          'components/wizards/ArrivalWizard/Finish/Finish.tsx',
          'components/wizards/ArrivalWizard/Finish/PaymentMethod.tsx',
        ]));
      });

      it.each(PAYMENT_SOURCES)('%s does not use the Firebase database', file => {
        const source = sourceOf(file);

        expect(source).not.toMatch(/['"]firebase\/database['"]/);
        expect(source).not.toMatch(/card-payments/);
      });

      it.each(PAYMENT_SOURCES)('%s takes the options and whether a fee is due from the server', file => {
        const source = sourceOf(file);

        expect(source).not.toMatch(/__CONF__\.(paymentMethods|homebasePayment)\b/);
        expect(source).not.toMatch(/\b(getSelectablePaymentMethods|getEnabledPaymentMethods|isPaymentDue)\b/);
      });

      it('requests the payment through the app API', () => {
        expect(sourceOf('modules/ui/arrivalPayment/remote.ts')).toMatch(/\bappApiRequest\b/);
      });

      it('no longer has a client module for invoice recipients', () => {
        expect(fs.existsSync(path.join(SRC, 'modules', 'invoiceRecipients'))).toBe(false);
        expect(sourceOf('modules/index.ts')).not.toMatch(/invoiceRecipients/);
      });
    });
  });
});
