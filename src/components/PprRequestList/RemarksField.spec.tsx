import React, { useState } from 'react';
import { renderWithTheme, screen, fireEvent } from '../../../test/renderWithTheme';
import RemarksField, { MAX_REVIEW_REMARKS_LENGTH } from './RemarksField';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key),
  }),
}));

const { MAX_LENGTHS } = require('../../../functions/ppr/domain/pprRequest');

const Controlled = ({ initial = '' }: { initial?: string }) => {
  const [value, setValue] = useState(initial);
  return <RemarksField value={value} onChange={setValue} label="ppr.adminRemarks" dataCy="ppr-review-remarks"/>;
};

const field = () => screen.getByLabelText('ppr.adminRemarks') as HTMLTextAreaElement;

describe('components', () => {
  describe('PprRequestList', () => {
    describe('RemarksField', () => {
      it('takes as much as the server keeps', () => {
        expect(MAX_REVIEW_REMARKS_LENGTH).toBe(MAX_LENGTHS.reviewRemarks);
        renderWithTheme(<Controlled/>);
        expect(field().maxLength).toBe(MAX_REVIEW_REMARKS_LENGTH);
      });

      it('names the field by its placeholder', () => {
        renderWithTheme(<Controlled/>);
        expect(field().placeholder).toBe('ppr.adminRemarks');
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
