import styled from 'styled-components';
import TextArea from '../TextArea';

export const NOTE_MAX_LENGTH = 1000;

export const Title = styled.h2`
  font-size: 1.3em;
  margin: 0 0 1em 0;
`;

export const Group = styled.div`
  margin-bottom: 1.2em;
`;

export const GroupLabel = styled.label`
  display: block;
  font-weight: bold;
  margin-bottom: 0.5em;
`;

export const Hint = styled.div`
  color: #666;
  font-size: 0.9em;
  margin-top: 0.3em;
`;

export const NoteArea = styled(TextArea)`
  width: 100%;
  min-height: 5em;
  font-size: 1em;
  font-family: inherit;
`;

export const ButtonRow = styled.div`
  display: flex;
  justify-content: space-between;
  gap: 0.5em;
  margin-top: 1em;
`;
