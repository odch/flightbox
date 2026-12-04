/**
 * A passenger count as the form of the wizards holds it: a number, or a string
 * of digits (the field shows both). Undefined for anything else.
 */
export function toPassengerCount(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return parseInt(value, 10);
  }
  return undefined;
}

/**
 * Above how many passengers the departure and arrival wizards ask the pilot
 * to confirm the count before going on (`confirmPassengerCountAbove` in the
 * project config), to catch typos such as 22 for 2. Undefined where the
 * project sets no number (of 0 or more): the wizards never ask then.
 */
export function getPassengerCountConfirmationThreshold(): number | undefined {
  // __CONF__ is not defined in unit tests unless a spec sets it
  const threshold = typeof __CONF__ !== 'undefined' && __CONF__ !== null
    ? __CONF__.confirmPassengerCountAbove
    : undefined;
  return typeof threshold === 'number' && threshold >= 0 ? threshold : undefined;
}

/**
 * Whether the wizard asks the pilot to confirm a passenger count: when it is
 * above the threshold, by default the one of the project config.
 */
export function needsPassengerCountConfirmation(
  passengerCount: unknown,
  threshold: number | undefined = getPassengerCountConfirmationThreshold()
): boolean {
  const count = toPassengerCount(passengerCount);
  return threshold !== undefined && count !== undefined && count > threshold;
}
