import styled from 'styled-components';
import KeepFocus from '../KeepFocus';

export const FieldRow = styled.div`
  margin-bottom: 1.5em;

  /* The fields at full width, their help below */
  & > div:first-child {
    width: 100%;
    margin-right: 0;
    margin-bottom: 0;
  }

  & textarea {
    font-size: 1.1em;
    line-height: 1.4;
  }
`;

export const HelpText = styled.p`
  color: #666;
  font-size: 0.9em;
  line-height: 1.4;
  margin: 0.25em 0 0 0;
`;

export const ErrorText = styled.p`
  color: ${props => props.theme.colors.danger};
  line-height: 1.4;
  margin-bottom: 1em;
`;

export const Buttons = styled(KeepFocus)`
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 0.5em 1em;
`;

// A live region in its place, so screen readers announce the confirmation
export const SavedStatus = styled.span`
  display: flex;
`;
