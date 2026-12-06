import React from 'react';
import styled from 'styled-components';
import {splitContacts} from '../../util/contactLinks';

// Line breaks as typed; a long address may wrap on a small screen
const Text = styled.div`
  white-space: pre-line;
  overflow-wrap: break-word;

  a {
    text-decoration: underline;
  }
`;

interface ContactTextProps {
  text: string;
  className?: string;
}

/**
 * A text admins wrote, such as the help text: with its line breaks, and its
 * e-mail addresses and phone numbers as links.
 */
const ContactText = ({text, className}: ContactTextProps) => (
  <Text className={className}>
    {splitContacts(text).map((part, index) => part.type === 'text'
      ? <React.Fragment key={index}>{part.text}</React.Fragment>
      : <a key={index} href={part.href}>{part.text}</a>
    )}
  </Text>
);

export default ContactText;
