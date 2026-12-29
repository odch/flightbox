import styled from 'styled-components';
import Button from '../Button';

// The buttons in the rows of the check: smaller than elsewhere, so that the
// actions of a row fit side by side and more rows on the screen. On small
// screens they stay high enough to be tapped.
const CompactButton = styled(Button)`
  font-size: 0.9em;
  white-space: nowrap;

  > div {
    padding: 5px 6px;
  }

  i {
    font-size: 20px;
  }

  span {
    margin: 0 3px 0 6px;
  }

  @media (max-width: 768px) {
    > div {
      padding: 10px 6px;
    }
  }
`;

export default CompactButton;
