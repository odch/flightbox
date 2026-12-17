import {AppApiError} from '../../util/appApi';
import {ReportFailure} from './actions';

const own = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

// The reference numbers of the movements the API lists as not reportable:
// each text once, in the order of the list; none for a missing or malformed
// list.
function referencesOf(details: Record<string, unknown> | null): string[] {
  const problems = details && own(details, 'problems') ? details.problems : null;
  if (!Array.isArray(problems)) {
    return [];
  }
  const references: string[] = [];
  problems.forEach(problem => {
    const reference = problem !== null && typeof problem === 'object' && own(problem, 'reference')
      ? problem.reference
      : undefined;
    if (typeof reference === 'string' && !references.includes(reference)) {
      references.push(reference);
    }
  });
  return references;
}

// What the form tells about a failed report: the API refused the caller
// (403, also for the customs data) or the month (400), or the month holds
// movements the report cannot render (422, with their reference numbers);
// everything else (401, 500, network, a malformed answer, a builder error)
// is a plain failure.
export function reportFailureOf(e: unknown): ReportFailure {
  if (e instanceof AppApiError) {
    if (e.status === 403) return 'forbidden';
    if (e.status === 400) return 'invalidDate';
    if (e.status === 422) return {kind: 'invalidMovements', references: referencesOf(e.details)};
  }
  return 'failed';
}
