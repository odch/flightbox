import React from 'react';
import { renderWithTheme, fireEvent } from '../../../test/renderWithTheme';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key, i18n: { language: 'de' } }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

import PrivacyPolicyForm from './PrivacyPolicyForm';

const PAGE = 'https://lspl.flightbox.aero/#/privacy';
const OWN = 'https://www.example.ch/datenschutz';
const policy = {
  operator: 'AeroClub Muster',
  address: 'Flugplatz 1',
  email: 'datenschutz@example.ch',
  customs: false,
  additions: null,
  textVersion: 1,
  publishedAt: '2026-12-29T10:00:00.000Z',
};

const renderForm = ({ url = null, stored = null, ...props }: any = {}) => {
  const allProps = {
    privacyPolicy: {
      visible: { policy: null, loaded: false, loadFailed: false },
      details: { policy: stored, url: PAGE, loaded: true, loadFailed: false },
      publishing: false,
      published: false,
      publishFailed: false,
    },
    privacyPolicyUrl: { url, saving: false },
    retention: { movements: 730, messages: 365, ppr: null },
    facts: {
      aerodromeName: 'Langenthal', personalLogins: true, flightboxAccount: true, firebaseAuth: false,
      ppr: false, members: false, invoices: false, stripe: false,
    },
    customsAvailable: true,
    loadPrivacyPolicyDetails: jest.fn(),
    publishPrivacyPolicy: jest.fn(),
    setPrivacyPolicyUrl: jest.fn(),
    ...props,
  };
  const { container } = renderWithTheme(<PrivacyPolicyForm {...allProps}/>);
  const cy = (name: string) => container.querySelector(`[data-cy="${name}"]`) as HTMLInputElement;
  const type = (name: string, value: string) => fireEvent.change(cy(name), { target: { value } });
  return { cy, type, props: allProps };
};

describe('PrivacyPolicyForm', () => {
  it('publishes the entries, with Customs preset where it is connected', () => {
    const { cy, type, props } = renderForm();

    type('operator', ' AeroClub Muster ');
    type('address', 'Flugplatz 1');
    type('email', 'datenschutz@example.ch');
    fireEvent.click(cy('privacy-policy-publish'));

    const { publishedAt, ...details } = policy;
    expect(props.publishPrivacyPolicy)
      .toHaveBeenCalledWith({ ...details, customs: true });
  });

  it('does not publish without the required entries', () => {
    const { cy, props } = renderForm();
    fireEvent.click(cy('privacy-policy-publish'));
    expect(props.publishPrivacyPolicy).not.toHaveBeenCalled();
  });

  it('does not publish while a retention period is missing', () => {
    const { cy } = renderForm({ stored: policy, retention: { movements: null, messages: 365, ppr: null } });
    expect(cy('privacy-policy-publish').disabled).toBe(true);
  });

  it('shows the preview on demand', () => {
    const { cy } = renderForm({ stored: policy });
    expect(cy('privacy-policy-preview')).toBeNull();
    fireEvent.click(cy('privacy-policy-preview-toggle'));
    expect(cy('privacy-policy-preview').textContent).toContain('AeroClub Muster');
  });

  it('shows the own link in force, with the confirmation still to give', () => {
    const { cy } = renderForm({ url: OWN });
    expect(cy('privacyPolicyUrl').value).toBe(OWN);
    expect(cy('privacy-policy-current').getAttribute('href')).toBe(OWN);
    expect(cy('ownPolicyConfirmed').checked).toBe(false);
  });

  it('needs the confirmation for an own link', () => {
    const { cy, type, props } = renderForm({ url: PAGE, stored: policy });

    fireEvent.click(cy('privacyPolicySource-own'));
    type('privacyPolicyUrl', OWN);
    expect(cy('own-privacy-policy-save').disabled).toBe(true);
    fireEvent.click(cy('ownPolicyConfirmed'));
    fireEvent.click(cy('own-privacy-policy-save'));

    expect(props.setPrivacyPolicyUrl).toHaveBeenCalledWith(OWN);
  });

  it('removes an own link without the confirmation', () => {
    const { cy, type, props } = renderForm({ url: OWN });
    type('privacyPolicyUrl', '');
    fireEvent.click(cy('own-privacy-policy-save'));
    expect(props.setPrivacyPolicyUrl).toHaveBeenCalledWith(null);
  });

  it('tells only when the link could not be pushed to Customs', () => {
    const timestamp = '2026-12-30T10:00:00.000Z';
    const shown = () => !!document.querySelector('[role=alert]');

    renderForm({ url: PAGE, stored: policy, customsSyncStatus: { status: 'ok', timestamp } });
    expect(shown()).toBe(false);

    renderForm({ url: PAGE, stored: policy, customsSyncStatus: { status: 'error', timestamp, httpStatus: 500 } });
    expect(shown()).toBe(true);
  });
});
