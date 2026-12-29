import React from 'react';
import PropTypes from 'prop-types';
import styled from 'styled-components';
import MaterialIcon from '../MaterialIcon';
import { useTranslation } from 'react-i18next';

const Wrapper = styled.div`
  width: 250px;
  background-color: ${props => props.theme.colors.background};
  height: 100%;
  display: flex;
  flex-direction: column;
  border: 1px solid #ddd;
  box-shadow: 0 0 2px rgba(0,0,0,.03), 0 2px 4px rgba(0,0,0,.06);

  @media (max-width: 768px) {
    width: 100%;
    height: auto;
    flex-direction: row;
  }
`;

const Header = styled.div`
  padding: 1rem;
  background-color: #fefefe;
  border-bottom: 1px solid #ddd;

  @media (max-width: 768px) {
    display: none;
  }
`;

const Title = styled.h2`
  margin: 0;
  font-size: 1.5em;
  font-weight: bold;
  color: ${props => props.theme.colors.main};
`;

const Menu = styled.nav`
  flex: 1;
  overflow-y: auto;

  @media (max-width: 768px) {
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
  }
`;

const MenuItem = styled.button<{ $active?: boolean }>`
  position: relative;
  width: 100%;
  display: flex;
  align-items: center;
  padding: 0.75rem 1rem;
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  transition: all 0.2s ease;
  color: #666;
  font-size: 1em;

  &:hover {
    background-color: rgba(0,0,0,.03);
  }

  ${props => props.$active && `
    background-color: ${props.theme.colors.main};
    color: white;

    &:hover {
      background-color: ${props.theme.colors.main};
    }
  `}

  @media (max-width: 768px) {
    flex: 1 1 calc(50% - 0px);
    min-width: 0;
    padding: 0.75rem 0.5rem;
    text-align: center;
    flex-direction: column;
    justify-content: center;
    font-size: 0.9em;
  }
`;

const IconWrapper = styled.span`
  margin-right: 0.75rem;
  display: flex;
  align-items: center;

  @media (max-width: 768px) {
    margin-right: 0;
    margin-bottom: 0.25rem;
  }
`;

// Number of open items (e.g. PPR requests): at the end of the item, on
// small screens at the icon
const Count = styled.span<{ $active?: boolean }>`
  position: absolute;
  top: 50%;
  right: 1rem;
  transform: translateY(-50%);
  min-width: 1.6em;
  padding: 0 0.45em;
  border-radius: 0.8em;
  box-sizing: border-box;
  font-size: 0.8em;
  font-weight: bold;
  line-height: 1.6em;
  text-align: center;
  color: ${props => props.$active ? props.theme.colors.main : 'white'};
  background-color: ${props => props.$active ? 'white' : props.theme.colors.main};

  @media (max-width: 768px) {
    top: 0.4rem;
    right: auto;
    left: calc(50% + 0.5rem);
    transform: none;
  }
`;

const Label = styled.span`
  font-weight: 400;
  line-height: 1.2;

  @media (max-width: 768px) {
    font-size: 0.8em;
  }
`;

const AdminNavigation = ({ activeTab, hiddenTabs, onTabChange, counts = {} }: any) => {
  const { t } = useTranslation();
  const navigationItems = [
    { key: 'export', label: t('admin.export'), icon: 'file_download' },
    { key: 'lock-movements', label: t('admin.lockMovements'), icon: 'lock' },
    { key: 'aerodrome-status', label: t('admin.aerodromeStatus'), icon: 'traffic' },
    { key: 'help-text', label: t('admin.helpText'), icon: 'help' },
    { key: 'operator-check', label: t('admin.operatorCheck'), icon: 'settings_input_antenna' },
    { key: 'messages', label: t('admin.messages'), icon: 'message' },
    { key: 'aircraft', label: t('admin.aircraft'), icon: 'flight' },
    { key: 'invoice-recipients', label: t('admin.invoiceRecipients'), icon: 'receipt' },
    { key: 'customs-self-declaration', label: t('admin.customsSelfDeclaration'), icon: 'verified_user' },
    { key: 'kiosk-access', label: t('admin.kioskAccess'), icon: 'person_add' },
    { key: 'guest-access', label: t('admin.guestAccess'), icon: 'person_add' },
    { key: 'read-access', label: t('admin.readAccess'), icon: 'visibility' },
    { key: 'ppr', label: t('admin.ppr'), icon: 'assignment' },
    { key: 'privacy', label: t('admin.privacy'), icon: 'security' },
    { key: 'api-access', label: t('admin.apiAccess'), icon: 'vpn_key' },
  ].filter(item => !hiddenTabs.includes(item.key));

  return (
    <Wrapper>
      <Header>
        <Title>{t('admin.title')}</Title>
      </Header>
      <Menu>
        {navigationItems.map(item => {
          const count = counts[item.key];
          return (
            <MenuItem
              key={item.key}
              $active={activeTab === item.key}
              aria-current={activeTab === item.key ? 'page' : undefined}
              onClick={() => onTabChange(item.key)}
              data-cy={item.key}
            >
              <IconWrapper>
                <MaterialIcon icon={item.icon} />
              </IconWrapper>
              <Label>{item.label}</Label>
              {count > 0 && (
                <Count
                  $active={activeTab === item.key}
                  title={t('admin.openCount', {count})}
                  aria-label={t('admin.openCount', {count})}
                  data-cy={`${item.key}-count`}
                >
                  {count}
                </Count>
              )}
            </MenuItem>
          );
        })}
      </Menu>
    </Wrapper>
  );
};

AdminNavigation.propTypes = {
  activeTab: PropTypes.string.isRequired,
  hiddenTabs: PropTypes.arrayOf(PropTypes.string).isRequired,
  onTabChange: PropTypes.func.isRequired,
  counts: PropTypes.objectOf(PropTypes.number),
};

export default AdminNavigation;
