import React, { useState } from 'react';
import { renderWithTheme, screen, fireEvent } from '../../../test/renderWithTheme';
import RemarksField, { MAX_REVIEW_REMARKS_LENGTH } from './RemarksField';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key),
  }),
}));

const { MAX_LENGTHS } = require('../../../functions/ppr/domain/pprRequest');

const Controlled = ({ initial = '', autoFocus }: { initial?: string; autoFocus?: boolean }) => {
  const [value, setValue] = useState(initial);
  return (
    <RemarksField value={value} onChange={setValue} label="ppr.pilotInfo" autoFocus={autoFocus} dataCy="ppr-review-remarks"/>
  );
};

const field = () => screen.getByLabelText('ppr.pilotInfo') as HTMLTextAreaElement;

describe('components', () => {
  describe('PprRequestList', () => {
    describe('RemarksField', () => {
      it('takes as much as the server keeps', () => {
        expect(MAX_REVIEW_REMARKS_LENGTH).toBe(MAX_LENGTHS.reviewRemarks);
        renderWithTheme(<Controlled/>);
        expect(field().maxLength).toBe(MAX_REVIEW_REMARKS_LENGTH);
      });

      // Also when it is filled in, e.g. with the information for pilots
      it('shows its label above it', () => {
        renderWithTheme(<Controlled initial="Piste 05/23"/>);

        const label = screen.getByText('ppr.pilotInfo');
        expect(label.tagName).toBe('LABEL');
        expect(label.nextElementSibling).toBe(field());
        expect(field().placeholder).toBe('');
      });

      it('is focused when it appears, where it is asked to be', () => {
        const { unmount } = renderWithTheme(<Controlled/>);
        expect(field()).not.toHaveFocus();
        unmount();

        renderWithTheme(<Controlled autoFocus/>);
        expect(field()).toHaveFocus();
      });

      it('grows with its lines, from 3 to 12 rows', () => {
        const { unmount } = renderWithTheme(<Controlled/>);
        expect(field().rows).toBe(3);
        fireEvent.change(field(), { target: { value: 'Piste 05/23\nVolte Süd\nFunk 122.155\nLandetaxe CHF 20' } });
        expect(field().rows).toBe(5);
        unmount();

        renderWithTheme(<Controlled initial={'Zeile\n'.repeat(30)}/>);
        expect(field().rows).toBe(12);
      });

      it('passes what is typed on', () => {
        renderWithTheme(<Controlled/>);
        fireEvent.change(field(), { target: { value: 'Bad weather' } });
        expect(field().value).toBe('Bad weather');
      });

      it('does not show the length of short remarks', () => {
        renderWithTheme(<Controlled initial={'x'.repeat(MAX_REVIEW_REMARKS_LENGTH - 301)}/>);
        expect(screen.queryByText(/ppr\.remarksLength/)).toBeNull();
        expect(field().getAttribute('aria-describedby')).toBeNull();
      });

      it('shows the length near the limit, as the description of the field', () => {
        renderWithTheme(<Controlled/>);
        fireEvent.change(field(), { target: { value: 'x'.repeat(MAX_REVIEW_REMARKS_LENGTH - 300) } });

        const length = screen.getByText(`ppr.remarksLength {"length":1200,"max":${MAX_REVIEW_REMARKS_LENGTH}}`);
        expect(field().getAttribute('aria-describedby')).toBe(length.id);
      });
    });
  });
});
