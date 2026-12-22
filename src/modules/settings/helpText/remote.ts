// The help text through the app API of the Cloud Functions: every signed-in
// user reads it, admins change it. Server side see
// functions/settings/http/settingsRoutes.js.
import { noteRefusal } from '../../../util/appApi';
import {functionsUrl} from '../../../util/functionsUrl';

const helpTextUrl = () =>
  functionsUrl('api/settings/help-text');

// The answer {text: string|null}; anything else counts as no text
function textOf(body: unknown): string | null {
  const text = body !== null && typeof body === 'object' ? (body as { text?: unknown }).text : null;
  return typeof text === 'string' && text !== '' ? text : null;
}

export async function loadHelpText(token: string): Promise<string | null> {
  const res = await fetch(helpTextUrl(), {
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });
  noteRefusal(res.status, token);
  if (!res.ok) {
    throw new Error(`Failed to load the help text: ${res.status}`);
  }
  return textOf(await res.json());
}

// null (or an empty text) removes the text; returns the text as stored
export async function saveHelpText(text: string | null, token: string): Promise<string | null> {
  const res = await fetch(helpTextUrl(), {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({ text }),
  });
  noteRefusal(res.status, token);
  if (!res.ok) {
    throw new Error(`Failed to save the help text: ${res.status}`);
  }
  return textOf(await res.json());
}
