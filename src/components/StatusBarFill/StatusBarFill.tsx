import styled from 'styled-components';

// The iPhone's status bar in the colour of the page's top, when installed:
// white like most pages, else $color.
//
// Since iOS 26, iOS draws a frosted, fading blur (Liquid Glass) over the top
// of an installed web app, and no meta tag or manifest key turns it off.
// WebKit shows a solid status bar instead when a fixed element spans the top
// of the page (at least 90 % of its width, more than 10 px high) with an
// opaque background-color, which it takes over.
//
// Below the headers (z-index) and, rendered last, above the content that
// scrolls by. The start page's header spans the top itself, but on phones the
// other pages have nothing fixed there.
const StatusBarFill = styled.div<{ $color?: string }>`
  display: none;
  position: fixed;
  z-index: 0;
  top: 0;
  left: 0;
  right: 0;
  height: 12px;
  background-color: ${props => props.$color || '#fff'};
  pointer-events: none;

  @media screen and (display-mode: standalone) {
    display: block;
  }
`;

export default StatusBarFill;
