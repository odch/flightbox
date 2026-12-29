import React, {useState} from 'react';
import styled from 'styled-components';
import {useTranslation} from 'react-i18next';
import MaterialIcon from '../MaterialIcon';
import {SectionName} from './sections';

const COLORS: Record<SectionName, string> = {
  todo: '#e0a000',
  waiting: '#1e6fd9',
  matching: '#3a9a4b',
  closed: '#999',
  notDetected: '#999',
};

// The sections that need work
const OPEN_AT_FIRST: SectionName[] = ['todo', 'waiting'];

const Wrapper = styled.section`
  border: 1px solid #ddd;
  border-radius: 2px;
  margin-bottom: 0.75em;
`;

const Heading = styled.h3`
  margin: 0;
  font-size: 1em;
  font-weight: normal;
`;

const Toggle = styled.button<{$color: string}>`
  display: flex;
  align-items: center;
  gap: 0.75em;
  width: 100%;
  padding: 0.75em;
  border: none;
  border-left: 4px solid ${props => props.$color};
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;

  &:hover, &:focus-visible {
    background-color: #f5f5f5;
  }
`;

const Count = styled.span`
  min-width: 1.4em;
  font-size: 1.4em;
  font-weight: bold;
  text-align: center;
`;

const Texts = styled.span`
  flex: 1;
  line-height: 1.35em;
`;

const Title = styled.span`
  display: block;
  font-weight: bold;
`;

const Hint = styled.span`
  display: block;
  color: #666;
  font-size: 0.9em;
`;

const Content = styled.div`
  padding: 0 0.75em;
  border-top: 1px solid #ddd;
`;

interface SectionProps {
  name: SectionName;
  count: number;
  children: React.ReactNode;
}

const Section = ({name, count, children}: SectionProps) => {
  const {t} = useTranslation();
  const [open, setOpen] = useState(OPEN_AT_FIRST.includes(name));
  return (
    <Wrapper data-testid={`operator-check-section-${name}`}>
      <Heading>
        <Toggle
          type="button"
          $color={COLORS[name]}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          data-cy={`operator-check-section-${name}`}
        >
          <Count>{count}</Count>
          <Texts>
            <Title>{t(`operatorCheck.section.${name}.title`)}</Title>
            <Hint>{t(`operatorCheck.section.${name}.hint`)}</Hint>
          </Texts>
          <MaterialIcon icon={open ? 'expand_less' : 'expand_more'}/>
        </Toggle>
      </Heading>
      {open && <Content>{children}</Content>}
    </Wrapper>
  );
};

export default Section;
