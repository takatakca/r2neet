/**
 * Basic↔Deep type switch (live re-proof 2026-12-19 07:30 EST): tapping
 * the other family card must move the chosen service to the same
 * duration in that family and reprice at once — no duration tap needed.
 *
 * Root cause of the stale total: on narrow screens the open card is
 * tracked separately from the chosen service (openFamilyId vs
 * serviceOptionId, and pick-service never synced familyId). When the
 * Deep card was the open one while a Basic service was chosen, tapping
 * Deep hit the "tap open card closes it" early return and the switch
 * (and its quote refresh) never ran; the footer kept the Basic total
 * until a duration tap forced a reprice.
 */
export interface FamilySwitchOption {
  id: string;
  categoryId: string;
  appointmentDurationMinutes?: number | null;
  requiredStaffCount: number;
}

/** Same-duration option in the tapped family (fewest crew, as listed). */
export function familySwitchTarget<T extends FamilySwitchOption>(
  options: readonly T[],
  current: FamilySwitchOption | null,
  familyId: string,
): T | null {
  if (!current || current.categoryId === familyId) return null;
  const minutes = current.appointmentDurationMinutes;
  const matches = options.filter(
    (option) =>
      option.categoryId === familyId &&
      (option.appointmentDurationMinutes ?? 0) >= 180 &&
      option.appointmentDurationMinutes === minutes,
  );
  matches.sort((a, b) => a.requiredStaffCount - b.requiredStaffCount);
  return matches[0] ?? null;
}

/**
 * Narrow screens: tapping the open card closes it — but only when the
 * chosen service already belongs to that family. If the chosen service
 * is from another family, the tap is a type switch and must run.
 */
export function shouldCloseOpenFamily(
  stacked: boolean,
  openFamilyId: string | null,
  tappedFamilyId: string,
  current: FamilySwitchOption | null,
): boolean {
  if (!stacked || openFamilyId !== tappedFamilyId) return false;
  return !current || current.categoryId === tappedFamilyId;
}
