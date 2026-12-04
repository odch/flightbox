import i18n from '../../i18n';
import { answerModeText, leavesRequestsToAdmins, NO_MANUAL_ANSWERS } from './manualAnswers';

const de = i18n.getFixedT('de');
const en = i18n.getFixedT('en');

const manual = (answers: Partial<typeof NO_MANUAL_ANSWERS>) => ({ ...NO_MANUAL_ANSWERS, ...answers });

describe('components', () => {
  describe('PprSettingsForm', () => {
    describe('manualAnswers', () => {
      describe('answerModeText', () => {
        it('names manual answers', () => {
          expect(answerModeText(de, 'manual', manual({ helicopters: true, runwayTypes: ['G'] }))).toBe('Manuell');
        });

        it.each([
          [manual({}), 'Automatisch', 'Automatically'],
          [manual({ helicopters: true }), 'Automatisch, ohne Hubschrauber', 'Automatic, except helicopters'],
          [manual({ mtowFrom: 5700 }), 'Automatisch unter 5700 kg MTOW', 'Automatic below 5700 kg MTOW'],
          [
            manual({ helicopters: true, mtowFrom: 2250 }),
            'Automatisch unter 2250 kg MTOW, ohne Hubschrauber',
            'Automatic below 2250 kg MTOW, except helicopters',
          ],
        ])('names the exceptions of automatic answers as before (%p)', (manualAnswers, german, english) => {
          expect(answerModeText(de, 'automatic', manualAnswers)).toBe(german);
          expect(answerModeText(en, 'automatic', manualAnswers)).toBe(english);
        });

        it('names the runways by their type', () => {
          expect(answerModeText(de, 'automatic', manual({ helicopters: true, runwayTypes: ['G'] })))
            .toBe('Automatisch, ohne Hubschrauber und Piste Gras');
          expect(answerModeText(en, 'automatic', manual({ helicopters: true, runwayTypes: ['G'] })))
            .toBe('Automatic, except helicopters and Grass runway');
          expect(answerModeText(de, 'automatic', manual({ runwayTypes: ['G'] })))
            .toBe('Automatisch, ohne Piste Gras');
        });

        it('lists three exceptions with commas', () => {
          expect(answerModeText(de, 'automatic', manual({ helicopters: true, mtowFrom: 2250, runwayTypes: ['A', 'G'] })))
            .toBe('Automatisch unter 2250 kg MTOW, ohne Hubschrauber, Piste Hartbelag und Piste Gras');
        });

        it('takes manual answers without runway types, as an older server sends them', () => {
          expect(answerModeText(de, 'automatic', { helicopters: true, mtowFrom: null } as any))
            .toBe('Automatisch, ohne Hubschrauber');
        });
      });

      describe('leavesRequestsToAdmins', () => {
        it('leaves all requests to admins with manual answers', () => {
          expect(leavesRequestsToAdmins('manual')).toBe(true);
        });

        it('leaves none to admins with automatic answers without exceptions', () => {
          expect(leavesRequestsToAdmins('automatic')).toBe(false);
          expect(leavesRequestsToAdmins('automatic', { helicopters: false, mtowFrom: null } as any)).toBe(false);
        });

        it.each([
          [manual({ helicopters: true })],
          [manual({ mtowFrom: 2250 })],
          [manual({ runwayTypes: ['G'] })],
        ])('leaves those of an exception to admins (%p)', manualAnswers => {
          expect(leavesRequestsToAdmins('automatic', manualAnswers)).toBe(true);
        });
      });
    });
  });
});
