import React from 'react';

interface PageDialog {
  name: string;
  component: React.ComponentType<{
    onCancel: () => void;
    onConfirm: () => void;
    formValues?: Record<string, unknown>;
  }>;
}

interface WizardDialogProps {
  dialogConf?: PageDialog;
  isVisible: boolean;
  hideDialog: (name: string) => void;
  getNextAction: () => () => void;
  // The values of the wizard, e.g. for a dialog that names what was entered
  formValues?: Record<string, unknown>;
}

const WizardDialog = ({ dialogConf, isVisible, hideDialog, getNextAction, formValues }: WizardDialogProps) => {
  if (!dialogConf || !isVisible) {
    return null;
  }

  const DialogComponent = dialogConf.component;
  const nextAction = getNextAction();

  return (
    <DialogComponent
      onCancel={() => hideDialog(dialogConf.name)}
      onConfirm={() => {
        hideDialog(dialogConf.name);
        nextAction();
      }}
      formValues={formValues}
    />
  );
};

export default WizardDialog;
