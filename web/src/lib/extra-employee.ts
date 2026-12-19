/**
 * Second-employee offer, coordinated with the service already chosen
 * (Matt 2026-12-18 19:00): Basic +$35/h, Deep +$45/h, one price only in
 * the pop-up, total for the chosen duration, maximum 2 employees.
 */
export function extraEmployeeOffer(
  categoryId: string,
  hours: number,
): { rateCents: number; totalCents: number } | null {
  if (categoryId !== 'cat_basic' && categoryId !== 'cat_deep') return null;
  const rateCents = categoryId === 'cat_deep' ? 4500 : 3500;
  return { rateCents, totalCents: rateCents * hours };
}
