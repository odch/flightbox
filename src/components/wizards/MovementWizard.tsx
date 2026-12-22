import React, {useEffect} from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import CommitFailureDialog from '../CommitFailureDialog';
import ModalDialog from '../ModalDialog';
import Centered from '../Centered';
import VerticalHeaderLayout from '../VerticalHeaderLayout';
import MaterialIcon from '../MaterialIcon';
import Button from '../Button';
import {getFromItemKey} from '../../util/reference-number';
import Breadcrumbs from './Breadcrumbs';
import { WizardState } from '../../modules/ui/wizard/reducer';
import useWizardNavigation from './useWizardNavigation';
import WizardDialog from './WizardDialog';
import { saveFailureOf, SaveFailureKind } from '../../modules/movements/saveFailure';
import { failureFieldLabels } from './commitFailureText';
import { history } from '../../history';

export const HeadingType = {
  CREATED: 'CREATED',
  UPDATED: 'UPDATED',
  NONE: 'NONE'
};

// The text of the commit failure dialog for each kind of failure.
const COMMIT_FAILURE_HINTS: Record<SaveFailureKind, string> = {
  'not-sent': 'commitFailure.notSent',
  'unknown-outcome': 'commitFailure.unknownOutcome',
  'retry': 'commitFailure.retry',
  'sign-in': 'commitFailure.signIn',
  'not-allowed': 'commitFailure.notAllowed',
  'not-found': 'commitFailure.notFound',
  'locked': 'commitFailure.locked',
  'invalid': 'commitFailure.invalid',
  'failed': 'commitFailure.message',
};

interface PageDialog {
  name: string;
  component: React.ComponentType<{
    onCancel: () => void;
    onConfirm: () => void;
    formValues?: Record<string, unknown>;
  }>;
  predicate?: (data: Record<string, unknown>) => Promise<boolean>;
}

export interface WizardPage {
  component: React.ComponentType<any>;
  label: string;
  dialog?: PageDialog;
}

interface MovementWizardProps {
  pages: WizardPage[];
  finishComponentClass: React.ComponentType<any>;
  wizard: WizardState;
  auth: { data: { admin: boolean; guest: boolean; kiosk?: boolean } };
  newMovementLabel: string;
  updateMovementLabel: string;
  lockDateLoading: boolean;
  // Pages that need the club and home-base aircraft lists (the arrival
  // wizard) wait for them and offer to load them again when they fail
  aircraftListsLoading?: boolean;
  aircraftListsFailed?: boolean;
  locked: boolean;
  className?: string;

  initNewMovement: () => void;
  editMovement: (key: string) => void;
  initMovement?: (() => void) | null;
  // Called when the wizard unmounts: a load for it that is still running
  // must not initialize the next wizard (sagas: initWizard).
  leaveWizard?: () => void;
  updateValues: (values: Record<string, unknown>) => void;
  nextPage: () => void;
  previousPage: () => void;
  cancel: () => void;
  finish: () => void;
  showDialog: (name: string) => void;
  hideDialog: (name: string) => void;
  saveMovement: () => void;
  unsetCommitError: () => void;
  loadLockDate: () => void;
  loadAircraftSettings: () => void;
}

const MovementWizard = (props: MovementWizardProps) => {
  const { t } = useTranslation();
  const params = useParams<{ key?: string }>();

  useEffect(() => {
    props.loadLockDate();
    props.loadAircraftSettings();
    if (typeof props.initMovement === 'function') {
      props.initMovement();
    } else if (params.key) {
      props.editMovement(params.key);
    } else {
      props.initNewMovement();
    }
    return () => {
      if (typeof props.leaveWizard === 'function') {
        props.leaveWizard();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Wizard steps change a Redux page index without a route change, so the
  // app-level scroll-to-top (keyed on the location) never fires between
  // steps. Reset the scroll on every step change so the flight type and
  // step header at the top of the page stay visible on mobile.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [props.wizard.page]);

  // While a save runs the user stays in the wizard, so its outcome (saved,
  // or why not, with the values kept) is always shown here. The save gives
  // up after 70 s at the latest (remoteApi.ts). history.block also makes
  // the browser ask before a reload or closing the tab.
  useEffect(() => (props.wizard.saving === true ? history.block(() => undefined) : undefined),
    [props.wizard.saving]);

  const isUpdate = typeof params.key === 'string' && params.key.length > 0;

  const breadcrumbItems = props.pages.map(page => ({
    label: page.label,
  }));

  const { goToPreviousPage, submitPage, getNextAction } = useWizardNavigation({
    pages: props.pages,
    wizard: props.wizard,
    updateValues: props.updateValues,
    nextPage: props.nextPage,
    previousPage: props.previousPage,
    saveMovement: props.saveMovement,
    showDialog: props.showDialog,
  });

  const currentPageDialog = props.pages[props.wizard.page - 1].dialog;

  // Guest and kiosk cannot open the movement list, so they cannot check
  // whether a new movement was saved. They are told to save again: a
  // duplicate can be removed by the aerodrome staff, a lost movement
  // cannot be found by anyone.
  const isSharedSession = props.auth.data.guest === true || props.auth.data.kiosk === true;
  const commitFailureHint = (kind: SaveFailureKind) =>
    (kind === 'unknown-outcome' && isSharedSession
      ? 'commitFailure.unknownOutcomeShared'
      : COMMIT_FAILURE_HINTS[kind]);

  const renderCommitFailureDialog = () => {
    const failure = saveFailureOf(props.wizard.commitError, { isUpdate });
    return (
      <CommitFailureDialog
        onClose={props.unsetCommitError}
        hint={t(commitFailureHint(failure.kind))}
        fields={failureFieldLabels(failure.fields, String(props.wizard.values.type), t)}
        errorMsg={(props.wizard.commitError as any).message}
      />
    );
  };

  // Without onBlur: the notice cannot be dismissed while the save runs.
  const savingNotice = props.wizard.saving === true
    ? (
      <ModalDialog content={
        <div data-cy="wizard-saving" role="status">
          <MaterialIcon icon="sync" rotate="left"/> {t('wizard.saving')}
        </div>
      }/>
    ) : null;

  const getMiddleItem = () => {
    if (props.aircraftListsFailed === true) {
      return (
        <Centered data-cy="aircraft-lists-failed">
          <p role="alert">{t('wizard.aircraftListsFailed')}</p>
          <Button
            label={t('wizard.retry')}
            icon="refresh"
            onClick={() => props.loadAircraftSettings()}
            dataCy="aircraft-lists-retry"
          />
        </Centered>
      );
    }

    if (props.wizard.initialized !== true
      || props.lockDateLoading === true
      || props.aircraftListsLoading === true) {
      return <Centered><MaterialIcon icon="sync" rotate="left"/> {t('wizard.loading')}</Centered>;
    }

    if (props.wizard.committed === true) {
      const FinishComponent = props.finishComponentClass;
      return <FinishComponent
        finish={props.finish}
        isUpdate={isUpdate}
        headingType={isUpdate ? HeadingType.UPDATED : HeadingType.CREATED}
      />;
    }

    const pageObj = props.pages[props.wizard.page - 1];
    const pageComponent = (
      <pageObj.component
        previousPage={goToPreviousPage}
        onSubmit={submitPage}
        cancel={props.cancel}
        readOnly={props.locked}
        isAdmin={props.auth.data.admin}
        isGuest={props.auth.data.guest}
        formValues={props.wizard.values}
      />
    );

    const dialog = (
      <WizardDialog
        dialogConf={currentPageDialog}
        isVisible={!!(currentPageDialog && props.wizard.dialogs[currentPageDialog.name])}
        hideDialog={props.hideDialog}
        getNextAction={getNextAction}
        formValues={props.wizard.values}
      />
    );

    const commitFailureDialog = props.wizard.commitError
      ? renderCommitFailureDialog()
      : null;

    return (
      <div>
        {pageComponent}
        {dialog}
        {commitFailureDialog}
      </div>
    );
  };

  const breadcrumbsTitle = isUpdate
    ? props.updateMovementLabel + ' (' + getFromItemKey(params.key as string) + ')'
    : props.newMovementLabel;

  return (
    <VerticalHeaderLayout>
      <div>
        {props.wizard.initialized === true && props.wizard.committed !== true &&
          <Breadcrumbs title={breadcrumbsTitle} items={breadcrumbItems} activeItem={props.wizard.page - 1}/>}
        <div>{getMiddleItem()}</div>
        {savingNotice}
      </div>
    </VerticalHeaderLayout>
  );
};

export default MovementWizard;
