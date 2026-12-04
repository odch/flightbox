import React from 'react';
import '../../i18n';
import userEvent from '@testing-library/user-event';
import {renderWithTheme, withTheme, screen, fireEvent, act} from '../../../test/renderWithTheme';
import HelpTextForm, {MAX_HELP_TEXT_LENGTH} from './HelpTextForm';
import type {HelpTextState} from '../../modules/settings/helpText/reducer';

const STATE: HelpTextState = {
  text: 'Fragen zur App? Tel. 079 123 45 67',
  loaded: true,
  loading: false,
  loadFailed: false,
  saving: false,
  saved: false,
  saveFailed: false,
};

describe('HelpTextForm', () => {
  const renderForm = (state: Partial<HelpTextState> = {}) => {
    const loadHelpText = jest.fn();
    const saveHelpText = jest.fn();
    const props = {helpText: {...STATE, ...state}, loadHelpText, saveHelpText};
    const view = renderWithTheme(<HelpTextForm {...props}/>);
    const rerender = (next: Partial<HelpTextState>) =>
      view.rerender(withTheme(<HelpTextForm {...props} helpText={{...STATE, ...next}}/>));
    return {...view, loadHelpText, saveHelpText, rerender};
  };

  const saveButton = () => screen.getByRole('button', {name: /Speichern/});

  afterEach(() => {
    jest.useRealTimers();
  });

  it('loads the text when it opens', () => {
    const {loadHelpText} = renderForm();

    expect(loadHelpText).toHaveBeenCalledTimes(1);
  });

  it('shows no form before the text of this visit is loaded', () => {
    const {container, rerender} = renderForm({loaded: false, text: null});
    expect(container).toBeEmptyDOMElement();

    // Loaded on an earlier visit, loading again
    rerender({loading: true});
    expect(container).toBeEmptyDOMElement();
  });

  it('says when the text could not be loaded', () => {
    renderForm({loaded: false, text: null, loadFailed: true});

    expect(screen.getByRole('alert')).toHaveTextContent('Die Hinweise konnten nicht geladen werden.');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('starts from the stored text and saves only a change', () => {
    renderForm();

    expect(screen.getByText('Hinweise auf der Hilfe-Seite')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue(STATE.text);
    expect(screen.getByRole('textbox')).toHaveAttribute('maxLength', String(MAX_HELP_TEXT_LENGTH));
    expect(saveButton()).toBeDisabled();
  });

  it('starts empty without a stored text', () => {
    renderForm({text: null});

    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('saves the text, trimmed', async () => {
    const user = userEvent.setup();
    const {saveHelpText} = renderForm({text: null});

    await user.type(screen.getByRole('textbox'), '  Kontakt:{Enter}support@flugplatz.ch  ');
    await user.click(saveButton());

    expect(saveHelpText).toHaveBeenCalledWith('Kontakt:\nsupport@flugplatz.ch');
  });

  it('removes the text when it is emptied', async () => {
    const user = userEvent.setup();
    const {saveHelpText} = renderForm();

    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), '   ');
    await user.click(saveButton());

    expect(saveHelpText).toHaveBeenCalledWith(null);
  });

  it('refuses a longer text', async () => {
    const user = userEvent.setup();
    const {saveHelpText} = renderForm();

    // Pasted past the limit of the field, e.g. by an older browser
    fireEvent.change(screen.getByRole('textbox'), {target: {value: 'x'.repeat(MAX_HELP_TEXT_LENGTH + 1)}});
    await user.click(saveButton());

    expect(screen.getByText('Höchstens 2000 Zeichen.')).toBeInTheDocument();
    expect(saveHelpText).not.toHaveBeenCalled();
  });

  it('waits while saving', () => {
    renderForm({saving: true});

    expect(saveButton()).toBeDisabled();
  });

  it('confirms a save for 5 seconds', () => {
    jest.useFakeTimers();
    const {rerender} = renderForm();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    rerender({saving: true});
    rerender({saved: true});
    expect(screen.getByRole('status')).toHaveTextContent('Gespeichert!');

    act(() => {
      jest.advanceTimersByTime(4999);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Gespeichert!');

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('does not confirm a save that is there already', () => {
    renderForm({saved: true});

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('confirms a save only while the field holds the saved text', async () => {
    const user = userEvent.setup();
    const {rerender} = renderForm();
    rerender({saving: true});
    rerender({saved: true});
    expect(screen.getByRole('status')).toHaveTextContent('Gespeichert!');

    await user.type(screen.getByRole('textbox'), '!');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('hides the confirmation while saving again', () => {
    const {rerender} = renderForm();
    rerender({saving: true});
    rerender({saved: true});

    rerender({saving: true});
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    rerender({saveFailed: true});
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('does not save spaces at the start or end only', async () => {
    const user = userEvent.setup();
    renderForm();

    await user.type(screen.getByRole('textbox'), '  {Enter}');

    expect(saveButton()).toBeDisabled();
  });

  it('starts over from the saved text', async () => {
    const user = userEvent.setup();
    const {rerender} = renderForm();

    await user.type(screen.getByRole('textbox'), ' Neuer Text ');
    expect(saveButton()).toBeEnabled();

    rerender({saving: true});
    rerender({text: `${STATE.text} Neuer Text`, saved: true});

    expect(screen.getByRole('textbox')).toHaveValue(`${STATE.text} Neuer Text`);
    expect(saveButton()).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Gespeichert!');
  });

  it('says when the text could not be saved and keeps the entry', async () => {
    const user = userEvent.setup();
    const {rerender} = renderForm();

    await user.type(screen.getByRole('textbox'), ' Neu');
    rerender({saving: true});
    rerender({saveFailed: true});

    expect(screen.getByRole('alert')).toHaveTextContent('Die Hinweise konnten nicht gespeichert werden.');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByRole('textbox')).toHaveValue(`${STATE.text} Neu`);
    expect(saveButton()).toBeEnabled();
  });
});
