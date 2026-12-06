import React from 'react';
import '../../i18n';
import {renderWithTheme, screen, fireEvent} from '../../../test/renderWithTheme';
import ReadAccessEmailList from './ReadAccessEmailList';

const PLACEHOLDER = 'Login (E-Mail)';

const state = (overrides: object = {}) => ({
  emails: ['a@example.ch', 'b@example.ch'],
  loaded: true,
  loading: false,
  loadFailed: false,
  pending: 0,
  changeFailure: null,
  ...overrides,
});

const renderList = (overrides: object = {}) => {
  const props = {
    loadReadAccess: jest.fn(),
    grantReadAccess: jest.fn(),
    revokeReadAccess: jest.fn(),
  };
  const result = renderWithTheme(<ReadAccessEmailList readAccess={state(overrides) as any} {...props}/>);
  return {...result, ...props};
};

const typeAndSubmit = (value: string) => {
  const input = screen.getByPlaceholderText(PLACEHOLDER) as HTMLInputElement;
  fireEvent.change(input, {target: {value}});
  fireEvent.submit(input.closest('form') as HTMLFormElement);
  return input;
};

describe('components', () => {
  describe('ReadAccessEmailList', () => {
    it('loads the list when shown', () => {
      const {loadReadAccess} = renderList();

      expect(loadReadAccess).toHaveBeenCalledTimes(1);
    });

    it('shows a loading text and no input until the list is loaded', () => {
      renderList({loaded: false, emails: []});

      expect(screen.getByText('Bitte warten ...')).toBeInTheDocument();
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    });

    it('tells when the list could not be loaded', () => {
      renderList({loaded: false, loadFailed: true, emails: []});

      expect(screen.getByRole('alert')).toHaveTextContent('Die Liste konnte nicht geladen werden.');
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    });

    it('keeps the list of an earlier load when a later one fails', () => {
      renderList({loadFailed: true});

      expect(screen.getByRole('alert')).toHaveTextContent('Die Liste konnte nicht geladen werden.');
      expect(screen.getByText('a@example.ch')).toBeInTheDocument();
    });

    it('lists the addresses in the order of the server, with an e-mail input', () => {
      renderList();

      const a = screen.getByText('a@example.ch');
      const b = screen.getByText('b@example.ch');
      expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByPlaceholderText(PLACEHOLDER)).toHaveAttribute('type', 'email');
    });

    it('shows a hint when the list is empty', () => {
      renderList({emails: []});

      expect(screen.getByText('Es sind noch keine Logins mit Leserechten erfasst.')).toBeInTheDocument();
    });

    it('grants read access to the trimmed, lower-cased address and clears the input', () => {
      const {grantReadAccess} = renderList();

      const input = typeAndSubmit('  Flugleiter@LSPL.ch ');

      expect(grantReadAccess).toHaveBeenCalledWith('flugleiter@lspl.ch');
      expect(input.value).toBe('');
    });

    it.each([
      ['without @', 'flugleiter'],
      ['with a space', 'flug leiter@lspl.ch'],
      ['with several addresses', 'a@x.ch,b@x.ch'],
      ['without a top-level domain', 'flugleiter@lspl'],
    ])('refuses an address %s, as the server would', (_, value) => {
      const {grantReadAccess} = renderList();

      typeAndSubmit(value);

      expect(screen.getByRole('alert')).toHaveTextContent('Bitte geben Sie eine gültige E-Mail-Adresse ein.');
      expect(grantReadAccess).not.toHaveBeenCalled();
    });

    it('refuses an address already on the list, also written otherwise', () => {
      const {grantReadAccess} = renderList();

      typeAndSubmit('A@Example.ch');

      expect(screen.getByRole('alert')).toHaveTextContent('Diese E-Mail-Adresse ist bereits erfasst.');
      expect(grantReadAccess).not.toHaveBeenCalled();
    });

    it('clears the input message on typing', () => {
      renderList();

      const input = typeAndSubmit('flugleiter');
      fireEvent.change(input, {target: {value: 'flugleiter@'}});

      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('revokes read access after confirmation', () => {
      const {revokeReadAccess} = renderList();

      const row = screen.getByText('b@example.ch').parentElement as HTMLElement;
      fireEvent.click(row.querySelector('button') as HTMLButtonElement);
      expect(revokeReadAccess).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', {name: /Löschen/}));
      expect(revokeReadAccess).toHaveBeenCalledWith('b@example.ch');
    });

    it('tells while changes are being saved', () => {
      renderList({pending: 1, emails: []});

      expect(screen.getByRole('status')).toHaveTextContent('Wird gespeichert ...');
      expect(screen.queryByText('Es sind noch keine Logins mit Leserechten erfasst.')).toBeNull();
    });

    it.each([
      ['too-many-entries', 'Es können höchstens 100 Logins Leserechte haben.'],
      ['invalid', 'Bitte geben Sie eine gültige E-Mail-Adresse ein.'],
      ['failed', 'Die Änderung konnte nicht gespeichert werden. Bitte versuchen Sie es erneut.'],
    ])('tells why a change failed (%s)', (changeFailure, message) => {
      renderList({changeFailure});

      expect(screen.getByRole('alert')).toHaveTextContent(message);
    });
  });
});
