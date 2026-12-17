import {AppApiError} from '../../util/appApi';
import {ReportFailure} from './actions';

// What the form tells about a failed report: the API refused the caller
// (403, also for the customs data) or the month (400); everything else
// (401, 500, network, a malformed answer, a builder error) is a plain
// failure.
export function reportFailureOf(e: unknown): ReportFailure {
  if (e instanceof AppApiError) {
    if (e.status === 403) return 'forbidden';
    if (e.status === 400) return 'invalidDate';
  }
  return 'failed';
}
