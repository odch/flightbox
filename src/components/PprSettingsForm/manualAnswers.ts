import type { PprManualAnswers } from '../../modules/ppr/actions';
import { runwaySurface } from '../../modules/ppr/runways';

type Translate = (key: string, options?: any) => string;

// The largest MTOW limit, as on the server (functions/ppr/domain/pprSettings.js)
export const MAX_MANUAL_MTOW = 1000000;

export const NO_MANUAL_ANSWERS: PprManualAnswers = { helicopters: false, mtowFrom: null, runwayTypes: [] };

// Whether some requests wait for an admin: all of them with manual answers,
// those the manual answers name with automatic ones
export const leavesRequestsToAdmins = (answerMode: string, manualAnswers: PprManualAnswers = NO_MANUAL_ANSWERS) =>
  answerMode !== 'automatic' || manualAnswers.helicopters || manualAnswers.mtowFrom !== null
  || (manualAnswers.runwayTypes || []).length > 0;

// A whole number of kg from 1 to the largest limit, as typed, or null
export const parseMtowLimit = (value?: string | null) => {
  const text = (value || '').trim();
  if (!/^\d+$/.test(text)) {
    return null;
  }
  const mtow = Number(text);
  return mtow >= 1 && mtow <= MAX_MANUAL_MTOW ? mtow : null;
};

// 'a', 'a und b', 'a, b und c'
const listWithAnd = (t: Translate, items: string[]) =>
  items.length > 1
    ? t('ppr.settings.exceptionsAnd', { list: items.slice(0, -1).join(', '), last: items[items.length - 1] })
    : items[0];

/**
 * The answer mode in short, with the requests an admin answers despite
 * automatic answers, e.g. 'Automatisch unter 2250 kg MTOW, ohne Hubschrauber
 * und Piste Gras'.
 */
export const answerModeText = (t: Translate, answerMode: string, manualAnswers: PprManualAnswers = NO_MANUAL_ANSWERS) => {
  if (answerMode !== 'automatic') {
    return t('ppr.settings.answerManual');
  }
  const { helicopters, mtowFrom } = manualAnswers;
  const exceptions = [
    ...(helicopters ? [t('ppr.settings.exceptHelicopters')] : []),
    ...(manualAnswers.runwayTypes || [])
      .map(runwayType => t('ppr.settings.exceptRunway', { surface: runwaySurface(t, runwayType) })),
  ];
  const belowLimit = mtowFrom !== null ? t('ppr.settings.answerAutomaticExceptMtow', { mtow: mtowFrom }) : null;
  if (exceptions.length === 0) {
    return belowLimit || t('ppr.settings.answerAutomatic');
  }
  return t('ppr.settings.answerAutomaticExcept', {
    answer: belowLimit || t('ppr.settings.answerAutomaticShort'),
    exceptions: listWithAnd(t, exceptions),
  });
};
