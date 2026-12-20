export function inGreaterMontreal(latitude: number, longitude: number): boolean {
  return latitude >= 44.5 && latitude <= 46.8 && longitude >= -75.5 && longitude <= -72;
}

/**
 * Dispatch settings are typed by hand. Montréal is about 45.5, -73.6, but the
 * west longitude is often entered as a positive magnitude and the two fields
 * are sometimes swapped. Pick the first reading that lands in the service
 * area; otherwise return the numbers as typed so the problem stays visible.
 */
export function dispatchOrigin(env: Record<string, string | undefined>) {
  const lat = env.BUSINESS_ORIGIN_LAT?.trim();
  const lng = env.BUSINESS_ORIGIN_LNG?.trim();
  if (!lat || !lng) return undefined;

  const a = Number(lat);
  const b = Number(lng);
  const readings: [number, number][] = [
    [a, b],
    [a, -b],
    [b, a],
    [b, -a],
  ];
  const [latitude, longitude] = readings.find(([x, y]) => inGreaterMontreal(x, y)) ?? [a, b];
  return { latitude, longitude };
}
