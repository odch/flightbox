import React from 'react';
import styled, { useTheme } from 'styled-components';
import Header from './Header';
import LanguageSwitch from '../LanguageSwitch';
import StatusBarFill from '../StatusBarFill';
import fullHeight from '../../style/fullHeight';

const Wrapper = styled.div`
  display: flex;
  ${fullHeight()}
  position: relative;

  @media screen and (max-width: 520px) {
    & {
      flex-direction: column;
    }
  }
`;

const StyledLanguageSwitch = styled(LanguageSwitch)`
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 10;
`;

// In the header's colour, only where the header spans the width of the page
const HeaderStatusBarFill = styled(StatusBarFill)`
  z-index: 1;

  @media screen and (min-width: 521px) {
    visibility: hidden;
  }
`;

const ContentWrapper = styled.div`
  width: 60%;
  display: flex;
  align-items: center;
  justify-content: center;

  @media screen and (max-width: 520px) {
    & {
      width: 100%;
      flex: 1;
    }
  }
`;

const ContentInnerWrapper = styled.div`
  width: 60%;
  max-width: 800px;
  padding: 1em;

  @media screen and (max-width: 520px) {
    & {
      width: 100%;
    }
  }
`;

// The page visitors enter on, the login (also of a PPR request): the logo
// and the aerodrome's name beside the content, above it on phones
const EntranceLayout = ({ children }: { children: React.ReactNode }) => {
  const theme: any = useTheme();
  return (
    <Wrapper>
      <StyledLanguageSwitch/>
      <Header/>
      <HeaderStatusBarFill $color={theme.colors.background}/>
      <ContentWrapper>
        <ContentInnerWrapper>{children}</ContentInnerWrapper>
      </ContentWrapper>
    </Wrapper>
  );
};

export default EntranceLayout;
