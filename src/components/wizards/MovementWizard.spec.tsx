import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { WizardState } from '../../modules/ui/wizard/reducer';

let mockParams: Record<string, string> = {};

jest.mock('react-router-dom', () => ({
  useParams: () => mockParams,
}));

// The keys themselves by default; the tests of the failure texts look them
// up in the German locale, as the user reads them.
let mockT: (key: string) => string = key => key;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => mockT(key) }),
}));

const mockGoToPreviousPage = jest.fn();
const mockSubmitPage = jest.fn();
const mockGetNextAction = jest.fn(() => jest.fn());

jest.mock('./useWizardNavigation', () => () => ({
  goToPreviousPage: mockGoToPreviousPage,
  submitPage: mockSubmitPage,
  getNextAction: mockGetNextAction,
}));

jest.mock('../VerticalHeaderLayout', () => {
  return ({ children }: any) => <div data-testid="layout">{children}</div>;
});

jest.mock('./Breadcrumbs', () => {
  return ({ title }: any) => <div data-testid="breadcrumbs">{title}</div>;
});

jest.mock('../Centered', () => {
  return ({ children }: any) => <div data-testid="centered">{children}</div>;
});

jest.mock('../MaterialIcon', () => {
  return () => <span data-testid="material-icon" />;
});

let mockCommitFailureProps: any = null;

jest.mock('../CommitFailureDialog', () => {
  return (props: any) => {
    mockCommitFailureProps = props;
    return <div data-testid="commit-failure-dialog">{props.errorMsg}</div>;
  };
});

let mockWizardDialogProps: any = null;

jest.mock('./WizardDialog', () => {
  return (props: any) => {
    mockWizardDialogProps = props;
    return <div data-testid="wizard-dialog" />;
  };
});

jest.mock('../../util/reference-number', () => ({
  getFromItemKey: (key: string) => `REF-${key}`,
}));

// The save's own errors are rendered in the failure dialog; only the
// sign-in token is replaced.
jest.mock('../../util/firebase', () => ({ getIdToken: jest.fn() }));

import MovementWizard from './MovementWizard';
import { getIdToken } from '../../util/firebase';
import { MovementApiError, saveMovementViaApi, SAVE_TIMEOUT_MS } from '../../modules/movements/remoteApi';
import { history } from '../../history';
import de from '../../locales/de.json';

const germanText = (key: string): string => {
  const text = key.split('.').reduce((node: any, part) => (
    node && typeof node === 'object' ? node[part] : undefined
  ), de);
  return typeof text === 'string' ? text : key;
};

const MockPageComponent = (props: any) => (
  <div
    data-testid="page-component"
    data-readonly={props.readOnly}
    data-is-admin={props.isAdmin}
    data-is-guest={props.isGuest}
    data-form-values={JSON.stringify(props.formValues)}
  />
);

const MockFinishComponent = (props: any) => (
  <div
    data-testid="finish-component"
    data-is-update={props.isUpdate}
    data-heading-type={props.headingType}
  />
);

const createProps = (overrides: any = {}) => ({
  pages: overrides.pages || [
    { component: MockPageComponent, label: 'Aircraft' },
    { component: MockPageComponent, label: 'Pilot' },
  ],
  finishComponentClass: overrides.finishComponentClass || MockFinishComponent,
  wizard: overrides.wizard || {
    initialized: true,
    page: 1,
    committed: false,
    values: { immatriculation: 'HBABC' },
    commitError: null,
    dialogs: {},
  } as WizardState,
  auth: overrides.auth || { data: { admin: false, guest: false } },
  newMovementLabel: overrides.newMovementLabel || 'New Departure',
  updateMovementLabel: overrides.updateMovementLabel || 'Edit Departure',
  lockDateLoading: overrides.lockDateLoading ?? false,
  locked: overrides.locked ?? false,

  initNewMovement: overrides.initNewMovement || jest.fn(),
  editMovement: overrides.editMovement || jest.fn(),
  initMovement: overrides.initMovement !== undefined ? overrides.initMovement : null,
  updateValues: overrides.updateValues || jest.fn(),
  nextPage: overrides.nextPage || jest.fn(),
  previousPage: overrides.previousPage || jest.fn(),
  cancel: overrides.cancel || jest.fn(),
  finish: overrides.finish || jest.fn(),
  showDialog: overrides.showDialog || jest.fn(),
  hideDialog: overrides.hideDialog || jest.fn(),
  saveMovement: overrides.saveMovement || jest.fn(),
  unsetCommitError: overrides.unsetCommitError || jest.fn(),
  loadLockDate: overrides.loadLockDate || jest.fn(),
  loadAircraftSettings: overrides.loadAircraftSettings || jest.fn(),
  leaveWizard: overrides.leaveWizard || jest.fn(),
});

describe('MovementWizard', () => {
  beforeEach(() => {
    mockParams = {};
  });

  describe('initialization', () => {
    it('calls loadLockDate and loadAircraftSettings on mount', () => {
      const loadLockDate = jest.fn();
      const loadAircraftSettings = jest.fn();
      render(<MovementWizard {...createProps({ loadLockDate, loadAircraftSettings })} />);

      expect(loadLockDate).toHaveBeenCalled();
      expect(loadAircraftSettings).toHaveBeenCalled();
    });

    it('calls initNewMovement when no key and no initMovement', () => {
      const initNewMovement = jest.fn();
      render(<MovementWizard {...createProps({ initNewMovement })} />);

      expect(initNewMovement).toHaveBeenCalled();
    });

    it('calls editMovement with key when route key param is set', () => {
      const editMovement = jest.fn();
      mockParams = { key: 'abc123' };
      render(<MovementWizard {...createProps({ editMovement })} />);

      expect(editMovement).toHaveBeenCalledWith('abc123');
    });

    it('calls initMovement when provided as a function', () => {
      const initMovement = jest.fn();
      const initNewMovement = jest.fn();
      const editMovement = jest.fn();
      render(<MovementWizard {...createProps({
        initMovement,
        initNewMovement,
        editMovement,
      })} />);

      expect(initMovement).toHaveBeenCalled();
      expect(initNewMovement).not.toHaveBeenCalled();
      expect(editMovement).not.toHaveBeenCalled();
    });
  });

  // A load for this wizard may still be running when its page goes (the
  // API can take seconds): leaving tells the sagas to drop it.
  describe('leaving', () => {
    it('calls leaveWizard when it unmounts, not before', () => {
      const leaveWizard = jest.fn();
      const { rerender, unmount } = render(<MovementWizard {...createProps({ leaveWizard })} />);
      rerender(<MovementWizard {...createProps({ leaveWizard })} />);

      expect(leaveWizard).not.toHaveBeenCalled();

      unmount();

      expect(leaveWizard).toHaveBeenCalledTimes(1);
    });
  });

  describe('loading state', () => {
    it('shows loading text when wizard is not initialized', () => {
      render(<MovementWizard {...createProps({
        wizard: { initialized: false, page: 1, committed: false, values: {}, commitError: null, dialogs: {} },
      })} />);

      expect(screen.getByText('wizard.loading')).toBeTruthy();
    });

    it('shows loading text when lockDateLoading is true', () => {
      render(<MovementWizard {...createProps({ lockDateLoading: true })} />);

      expect(screen.getByText('wizard.loading')).toBeTruthy();
    });
  });

  describe('breadcrumbs', () => {
    it('shows breadcrumbs when initialized and not committed', () => {
      render(<MovementWizard {...createProps()} />);

      expect(screen.getByTestId('breadcrumbs')).toBeTruthy();
    });

    it('hides breadcrumbs when not initialized', () => {
      render(<MovementWizard {...createProps({
        wizard: { initialized: false, page: 1, committed: false, values: {}, commitError: null, dialogs: {} },
      })} />);

      expect(screen.queryByTestId('breadcrumbs')).toBeNull();
    });

    it('hides breadcrumbs when committed', () => {
      render(<MovementWizard {...createProps({
        wizard: { initialized: true, page: 1, committed: true, values: {}, commitError: null, dialogs: {} },
      })} />);

      expect(screen.queryByTestId('breadcrumbs')).toBeNull();
    });

    it('shows new movement label when no key', () => {
      render(<MovementWizard {...createProps({ newMovementLabel: 'New Arrival' })} />);

      expect(screen.getByTestId('breadcrumbs').textContent).toBe('New Arrival');
    });

    it('shows update movement label with reference when key is set', () => {
      mockParams = { key: 'dep123' };
      render(<MovementWizard {...createProps({
        updateMovementLabel: 'Edit Departure',
      })} />);

      expect(screen.getByTestId('breadcrumbs').textContent).toBe('Edit Departure (REF-dep123)');
    });
  });

  describe('committed state', () => {
    it('renders finish component with CREATED for new movement', () => {
      render(<MovementWizard {...createProps({
        wizard: { initialized: true, page: 1, committed: true, values: {}, commitError: null, dialogs: {} },
      })} />);

      const finish = screen.getByTestId('finish-component');
      expect(finish.getAttribute('data-is-update')).toBe('false');
      expect(finish.getAttribute('data-heading-type')).toBe('CREATED');
    });

    it('renders finish component with UPDATED for existing movement', () => {
      mockParams = { key: 'dep123' };
      render(<MovementWizard {...createProps({
        wizard: { initialized: true, page: 1, committed: true, values: {}, commitError: null, dialogs: {} },
      })} />);

      const finish = screen.getByTestId('finish-component');
      expect(finish.getAttribute('data-is-update')).toBe('true');
      expect(finish.getAttribute('data-heading-type')).toBe('UPDATED');
    });
  });

  describe('active page state', () => {
    it('renders the current page component', () => {
      render(<MovementWizard {...createProps()} />);

      expect(screen.getByTestId('page-component')).toBeTruthy();
    });

    it('passes correct props to page component', () => {
      render(<MovementWizard {...createProps({
        locked: true,
        auth: { data: { admin: true, guest: false } },
      })} />);

      const page = screen.getByTestId('page-component');
      expect(page.getAttribute('data-readonly')).toBe('true');
      expect(page.getAttribute('data-is-admin')).toBe('true');
      expect(page.getAttribute('data-is-guest')).toBe('false');
    });

    it('gives the dialog of the page the values of the wizard', () => {
      mockWizardDialogProps = null;
      render(<MovementWizard {...createProps()} />);

      expect(mockWizardDialogProps.formValues).toEqual({ immatriculation: 'HBABC' });
    });
  });

  describe('scroll to top on step change', () => {
    let scrollToSpy: jest.Mock;
    let originalScrollTo: typeof window.scrollTo;

    beforeEach(() => {
      originalScrollTo = window.scrollTo;
      scrollToSpy = jest.fn();
      (window as any).scrollTo = scrollToSpy;
    });

    afterEach(() => {
      (window as any).scrollTo = originalScrollTo;
    });

    it('scrolls to the top when the wizard page changes', () => {
      const props = createProps();
      const { rerender } = render(<MovementWizard {...props} />);
      scrollToSpy.mockClear();

      rerender(<MovementWizard {...props} wizard={{ ...props.wizard, page: 2 }} />);

      expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
    });

    it('does not scroll when the page stays the same', () => {
      const props = createProps();
      const { rerender } = render(<MovementWizard {...props} />);
      scrollToSpy.mockClear();

      rerender(<MovementWizard {...props} locked={true} />);

      expect(scrollToSpy).not.toHaveBeenCalled();
    });
  });

  describe('commit error', () => {
    it('renders CommitFailureDialog when commitError is set', () => {
      render(<MovementWizard {...createProps({
        wizard: {
          initialized: true, page: 1, committed: false, values: {},
          commitError: { message: 'Save failed' }, dialogs: {},
        },
      })} />);

      const dialog = screen.getByTestId('commit-failure-dialog');
      expect(dialog.textContent).toBe('Save failed');
    });

    it('does not render CommitFailureDialog when commitError is null', () => {
      render(<MovementWizard {...createProps()} />);

      expect(screen.queryByTestId('commit-failure-dialog')).toBeNull();
    });
  });
  describe('saving', () => {
    const wizardWith = (extra: Record<string, unknown>) => ({
      initialized: true,
      page: 2,
      committed: false,
      values: { type: 'departure', immatriculation: 'HBABC', remarks: 'Kept' },
      commitError: null,
      dialogs: {},
      ...extra,
    });

    let blockSpy: jest.SpyInstance;
    let unblock: jest.Mock;

    beforeEach(() => {
      unblock = jest.fn();
      blockSpy = jest.spyOn(history, 'block').mockImplementation(() => unblock);
    });

    afterEach(() => {
      blockSpy.mockRestore();
    });

    it('shows a saving notice that cannot be dismissed while a save runs', () => {
      const unsetCommitError = jest.fn();
      const cancel = jest.fn();
      render(<MovementWizard {...createProps({
        wizard: wizardWith({ saving: true }),
        unsetCommitError,
        cancel,
      })} />);

      const notice = document.querySelector('[data-cy=wizard-saving]') as HTMLElement;
      expect(notice).not.toBeNull();
      expect(notice.getAttribute('role')).toBe('status');
      expect(notice.textContent).toContain('wizard.saving');

      // A click on the mask of the notice does not close it.
      fireEvent.click(screen.getByTestId('modal-mask'));

      expect(document.querySelector('[data-cy=wizard-saving]')).not.toBeNull();
      expect(unsetCommitError).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
    });

    it('shows no saving notice when no save runs', () => {
      const { rerender } = render(<MovementWizard {...createProps({
        wizard: wizardWith({ saving: false }),
      })} />);

      expect(document.querySelector('[data-cy=wizard-saving]')).toBeNull();

      rerender(<MovementWizard {...createProps({ wizard: wizardWith({}) })} />);

      expect(document.querySelector('[data-cy=wizard-saving]')).toBeNull();
    });

    it('removes the saving notice when the save has ended', () => {
      const props = createProps({ wizard: wizardWith({ saving: true }) });
      const { rerender } = render(<MovementWizard {...props} />);

      rerender(<MovementWizard {...props} wizard={wizardWith({ saving: false, committed: true })} />);

      expect(document.querySelector('[data-cy=wizard-saving]')).toBeNull();
      expect(screen.getByTestId('finish-component')).toBeTruthy();
    });

    it('keeps the user in the wizard while a save runs', () => {
      const props = createProps({ wizard: wizardWith({ saving: true }) });
      const { rerender } = render(<MovementWizard {...props} />);

      expect(blockSpy).toHaveBeenCalledTimes(1);
      expect(unblock).not.toHaveBeenCalled();

      // The blocker ignores every transition: it neither retries it nor
      // lets it through.
      const blocker = blockSpy.mock.calls[0][0];
      const retry = jest.fn();
      expect(blocker({ action: 'POP', location: {}, retry })).toBeUndefined();
      expect(retry).not.toHaveBeenCalled();

      rerender(<MovementWizard {...props} wizard={wizardWith({ saving: true, page: 2 })} />);

      expect(blockSpy).toHaveBeenCalledTimes(1);

      rerender(<MovementWizard {...props} wizard={wizardWith({ saving: false })} />);

      expect(unblock).toHaveBeenCalledTimes(1);
      expect(blockSpy).toHaveBeenCalledTimes(1);
    });

    it('never blocks leaving when no save runs', () => {
      const { rerender, unmount } = render(<MovementWizard {...createProps({
        wizard: wizardWith({ saving: false }),
      })} />);
      rerender(<MovementWizard {...createProps({ wizard: wizardWith({}) })} />);
      unmount();

      render(<MovementWizard {...createProps()} />);

      expect(blockSpy).not.toHaveBeenCalled();
      expect(unblock).not.toHaveBeenCalled();
    });

    it('lets the user go again when the wizard unmounts while saving', () => {
      const { unmount } = render(<MovementWizard {...createProps({
        wizard: wizardWith({ saving: true }),
      })} />);

      expect(blockSpy).toHaveBeenCalledTimes(1);

      unmount();

      expect(unblock).toHaveBeenCalledTimes(1);
    });
  });

  describe('failure dialog', () => {
    const failedWizard = (commitError: Record<string, unknown>, values: Record<string, unknown> = {
      type: 'departure', immatriculation: 'HBABC', remarks: 'Kept',
    }) => ({
      initialized: true,
      page: 2,
      committed: false,
      values,
      commitError,
      dialogs: {},
    });

    beforeEach(() => {
      mockCommitFailureProps = null;
      mockT = germanText;
    });

    afterEach(() => {
      mockT = key => key;
    });

    const hintFor = (commitError: Record<string, unknown>, key?: string, auth?: unknown) => {
      mockParams = key ? { key } : {};
      const { unmount } = render(<MovementWizard {...createProps({
        wizard: failedWizard(commitError),
        auth,
      })} />);
      const hint = mockCommitFailureProps.hint;
      unmount();
      return hint;
    };

    describe('names the cause of a failed save', () => {
      it('when the movement was not sent', () => {
        const hint = hintFor({
          message: 'Offline: the movement was not sent',
          status: 0, code: 'unavailable', reason: 'offline', sent: false,
        });

        expect(hint).toBe('Keine Verbindung: Die Bewegung wurde nicht gesendet. Ihre Angaben '
          + 'bleiben erhalten; speichern Sie erneut, sobald die Verbindung wieder besteht.');
      });

      it('when it is unknown whether a new movement was saved', () => {
        const expected = 'Es ist nicht bekannt, ob die Bewegung gespeichert wurde. Prüfen Sie die '
          + 'Bewegungsliste, bevor Sie erneut speichern, sonst wird sie womöglich doppelt erfasst.';

        expect(hintFor({
          message: 'Network error', status: 0, code: 'unavailable', reason: 'network',
        })).toBe(expected);
        expect(hintFor({
          message: 'Internal error', status: 500, code: 'internal', reason: null,
        })).toBe(expected);
      });

      // Guest and kiosk cannot open the movement list, so they cannot check
      // it. Saving again risks a duplicate the aerodrome staff can remove;
      // not saving would lose the movement.
      it('when it is unknown whether a guest or the kiosk saved a new movement', () => {
        const expected = 'Es ist nicht bekannt, ob die Bewegung gespeichert wurde. Ihre Angaben '
          + 'bleiben erhalten; speichern Sie erneut. Wird die Bewegung dadurch doppelt erfasst, '
          + 'entfernt das Flugplatzpersonal den doppelten Eintrag.';
        const networkError = { message: 'Network error', status: 0, code: 'unavailable', reason: 'network' };
        const serverError = { message: 'Internal error', status: 500, code: 'internal', reason: null };
        const guest = { data: { admin: false, guest: true, kiosk: false } };
        const kiosk = { data: { admin: false, guest: false, kiosk: true } };

        [guest, kiosk].forEach(auth => {
          expect(hintFor(networkError, undefined, auth)).toBe(expected);
          expect(hintFor(serverError, undefined, auth)).toBe(expected);
        });
      });

      // The technical message of the save is shown under the hint. It must
      // not tell a guest or the kiosk to check the movement list either,
      // so the real errors of a lost answer are rendered here.
      describe('with the errors of a save whose answer was lost', () => {
        const originalFetch = global.fetch;

        beforeEach(() => {
          (global as any).__FIREBASE_PROJECT_ID__ = 'flightbox-test';
          (getIdToken as jest.Mock).mockResolvedValue('id-token');
        });

        afterEach(() => {
          delete (global as any).__FIREBASE_PROJECT_ID__;
          global.fetch = originalFetch;
          jest.useRealTimers();
        });

        const failedSave = (promise: Promise<unknown>) => promise.then(
          () => { throw new Error('expected a rejection'); },
          error => error
        );

        const networkFailure = () => {
          global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'));
          return failedSave(saveMovementViaApi('/departures', null, { immatriculation: 'HBKOF' }));
        };

        const timeout = async () => {
          jest.useFakeTimers();
          global.fetch = jest.fn((url: string, init: RequestInit) => new Promise((resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError')));
          })) as any;
          const error = failedSave(saveMovementViaApi('/departures', null, { immatriculation: 'HBKOF' }));
          await jest.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS);
          jest.useRealTimers();
          return error;
        };

        const dialogFor = (commitError: unknown, auth: unknown) => {
          mockParams = {};
          const { unmount } = render(<MovementWizard {...createProps({
            wizard: failedWizard(commitError as Record<string, unknown>),
            auth,
          })} />);
          const dialog = { hint: mockCommitFailureProps.hint, errorMsg: mockCommitFailureProps.errorMsg };
          unmount();
          return dialog;
        };

        it('does not tell a guest or the kiosk to check the movement list', async () => {
          const shared = 'Es ist nicht bekannt, ob die Bewegung gespeichert wurde. Ihre Angaben '
            + 'bleiben erhalten; speichern Sie erneut. Wird die Bewegung dadurch doppelt erfasst, '
            + 'entfernt das Flugplatzpersonal den doppelten Eintrag.';
          const guest = { data: { admin: false, guest: true, kiosk: false } };
          const kiosk = { data: { admin: false, guest: false, kiosk: true } };
          const errors = [await networkFailure(), await timeout()];

          errors.forEach(error => {
            expect(error).toBeInstanceOf(MovementApiError);
            [guest, kiosk].forEach(auth => {
              const { hint, errorMsg } = dialogFor(error, auth);
              expect(hint).toBe(shared);
              expect(errorMsg).toBeTruthy();
              expect(errorMsg).not.toMatch(/list|liste|before saving|save again/i);
            });
          });
        });
      });

      it('tells a guest or the kiosk the same as anyone else for every other failure', () => {
        const guest = { data: { admin: false, guest: true, kiosk: false } };
        const kiosk = { data: { admin: false, guest: false, kiosk: true } };
        const pilot = { data: { admin: false, guest: false, kiosk: false } };
        const cases: Array<[Record<string, unknown>, string | undefined]> = [
          [{ message: 'Network error', status: 0, code: 'unavailable', reason: 'network' }, 'dep1'],
          [{ message: 'Offline', status: 0, code: 'unavailable', reason: 'offline', sent: false }, undefined],
          [{ message: 'Internal error', status: 500, code: 'internal', reason: 'rules-rejected' }, undefined],
          [{ message: 'Not allowed', status: 403, code: 'permission-denied', reason: null }, undefined],
        ];

        cases.forEach(([error, key]) => {
          const expected = hintFor(error, key, pilot);
          expect(hintFor(error, key, guest)).toBe(expected);
          expect(hintFor(error, key, kiosk)).toBe(expected);
        });
      });

      it('when an edit may be saved again', () => {
        const expected = 'Die Änderung konnte nicht bestätigt werden. Ihre Angaben bleiben '
          + 'erhalten; Sie können erneut speichern.';

        expect(hintFor({
          message: 'Network error', status: 0, code: 'unavailable', reason: 'network',
        }, 'dep1')).toBe(expected);
        expect(hintFor({
          message: 'Internal error', status: 500, code: 'internal', reason: null,
        }, 'dep1')).toBe(expected);
      });

      it('when the movement lies in a locked period', () => {
        expect(hintFor({
          message: 'Locked', status: 409, code: 'failed-precondition', reason: 'locked',
        }, 'dep1')).toBe('Die Bewegung liegt in einem gesperrten Zeitraum und kann nicht mehr '
          + 'gespeichert werden.');
      });

      it('when the user may not save the movement', () => {
        expect(hintFor({
          message: 'Not allowed', status: 403, code: 'permission-denied', reason: 'not-owner',
        }, 'dep1')).toBe('Sie dürfen diese Bewegung nicht speichern.');
      });

      it('when the sign-in is no longer valid', () => {
        const expected = 'Ihre Anmeldung ist nicht mehr gültig. Notieren Sie Ihre Angaben und '
          + 'melden Sie sich erneut an.';

        expect(hintFor({
          message: 'Unauthorized', status: 401, code: 'unauthenticated', reason: null,
        })).toBe(expected);
        expect(hintFor({
          message: 'Not signed in', status: 0, code: 'unauthenticated', reason: 'no-id-token',
          sent: false,
        })).toBe(expected);
      });

      it('when the edited movement no longer exists', () => {
        expect(hintFor({
          message: 'Movement not found', status: 404, code: 'not-found', reason: null,
        }, 'dep1')).toBe('Diese Bewegung gibt es nicht mehr; sie wurde wohl gelöscht.');
      });

      it('with the generic text for any other failure', () => {
        expect(hintFor({ message: 'Save failed' }))
          .toBe('Die Daten konnten nicht gespeichert werden.');
      });

      // A write the database rules refused changes nothing.
      it('as not saved when the database rules refused the write', () => {
        expect(hintFor({
          message: 'Internal error', status: 500, code: 'internal', reason: 'rules-rejected',
        })).toBe('Die Daten konnten nicht gespeichert werden.');
      });
    });

    it('lists the refused fields with their help texts and keeps the technical message', () => {
      render(<MovementWizard {...createProps({
        wizard: failedWizard({
          message: 'Validation failed: runway, flightType',
          status: 400,
          code: 'invalid-argument',
          reason: null,
          validationErrors: [
            { field: 'runway', reason: 'required' },
            { field: 'flightType', reason: 'not-allowed' },
          ],
        }),
      })} />);

      expect(mockCommitFailureProps.hint).toBe('Folgende Angaben wurden nicht akzeptiert:');
      expect(mockCommitFailureProps.fields).toEqual([
        'Wählen Sie hier die Pistenrichtung für den Abflug aus.',
        'Wählen Sie hier den Typ des Fluges aus.',
      ]);
      expect(mockCommitFailureProps.errorMsg).toBe('Validation failed: runway, flightType');
      expect(screen.getByTestId('commit-failure-dialog').textContent)
        .toBe('Validation failed: runway, flightType');
    });

    it('names the arrival runway on an arrival', () => {
      render(<MovementWizard {...createProps({
        wizard: failedWizard({
          message: 'Validation failed: runway',
          status: 400,
          code: 'invalid-argument',
          reason: null,
          validationErrors: [{ field: 'runway', reason: 'required' }],
        }, { type: 'arrival' }),
      })} />);

      expect(mockCommitFailureProps.fields).toEqual([
        'Wählen Sie hier die Pistenrichtung für die Landung aus.',
      ]);
    });

    it('gives no fields when none were refused', () => {
      render(<MovementWizard {...createProps({
        wizard: failedWizard({ message: 'Save failed' }),
      })} />);

      expect(mockCommitFailureProps.fields).toEqual([]);
      expect(mockCommitFailureProps.errorMsg).toBe('Save failed');
    });

    it('returns to the filled form when the failure dialog is closed', () => {
      const unsetCommitError = jest.fn();
      const values = { type: 'departure', immatriculation: 'HBABC', remarks: 'Kept' };
      const props = createProps({
        wizard: failedWizard({
          message: 'Network error', status: 0, code: 'unavailable', reason: 'network',
        }, values),
        unsetCommitError,
      });
      const { rerender } = render(<MovementWizard {...props} />);

      mockCommitFailureProps.onClose();

      expect(unsetCommitError).toHaveBeenCalledTimes(1);

      rerender(<MovementWizard {...props} wizard={{ ...props.wizard, commitError: null }} />);

      expect(screen.queryByTestId('commit-failure-dialog')).toBeNull();
      expect(screen.queryByTestId('finish-component')).toBeNull();
      expect(JSON.parse(screen.getByTestId('page-component')
        .getAttribute('data-form-values') as string)).toEqual(values);
      expect(mockWizardDialogProps.formValues).toEqual(values);
    });
  });
});
