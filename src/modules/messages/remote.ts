// The messages of the contact form through the app API, whose database node
// is locked for the app. Server side see functions/messages: everybody
// signed in (guest and kiosk sessions included) sends a message, admins
// read them.
import {appApiRequest} from '../../util/appApi';

export interface Message {
  key: string;
  name?: string;
  email?: string;
  phone?: string;
  message?: string;
  timestamp?: number;
}

export interface MessageValues {
  name?: string;
  email?: string;
  phone?: string;
  message?: string;
}

// Newest first; entries without their key are left out
export async function loadAll(token: string): Promise<Message[]> {
  const {messages} = await appApiRequest('GET', 'messages', token);
  return Array.isArray(messages)
    ? messages.filter(message => message && typeof message.key === 'string')
    : [];
}

// The server adds the time and ignores other fields
export async function save(values: MessageValues, token: string): Promise<void> {
  const {name, email, phone, message} = values || {};
  await appApiRequest('POST', 'messages', token, {name, email, phone, message});
}
