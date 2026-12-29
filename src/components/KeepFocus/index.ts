import type { MouseEvent } from 'react';
import styled from 'styled-components';

// Pressing a button does not take the focus from the field: its error, which
// appears then, would move the button from under the pointer and the click
// would be lost
const KeepFocus = styled.div.attrs({ onMouseDown: (e: MouseEvent) => e.preventDefault() })``;

export default KeepFocus;
