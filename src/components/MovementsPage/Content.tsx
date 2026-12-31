import React from 'react';
import styled from 'styled-components';

const Content = styled.div`
  padding: 2em;
  
  @media (max-width: 768px) {
    padding: 12px 0.5em 0.5em; /* starts below the StatusBarFill */
  }
`;

export default Content;
