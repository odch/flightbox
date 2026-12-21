// Session mode (firebaseAuth: false): the session client
// (./sessionAuthClient.ts) asks GET /users/me/session who a token is; the
// same answer carries the session flags, which the auth sagas load right
// after (modules/auth/remote.ts loadSession). The client shares its
// request here so that the flags of that token are not asked again: one
// request at the start and at every sign-in instead of two.
//
// Taken once, and only shortly after it was asked: a later load of the
// flags asks the server. Nothing is shared in Firebase mode. Holds the
// token only to match it, in memory; never logged.

type Answer = Promise<Record<string, any>>;

// Longer than the request may take (its timeout is 15 s)
const SHARED_FOR_MS = 30000;

let shared: { token: string; answer: Answer; at: number } | null = null;

export function shareSessionAnswer(token: string, answer: Answer): void {
  // Taken or not, the request must not reject unhandled because of this
  answer.catch(() => undefined);
  shared = { token, answer, at: Date.now() };
}

// The shared answer for `token`, once; undefined when there is none
export function takeSessionAnswer(token: string): Answer | undefined {
  if (!shared || shared.token !== token || Date.now() - shared.at > SHARED_FOR_MS) {
    return undefined;
  }
  const { answer } = shared;
  shared = null;
  return answer;
}
