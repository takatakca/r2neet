export function inGreaterMontreal(latitude: number, longitude: number): boolean {
  return latitude >= 44.5 && latitude <= 46.8 && longitude >= -75.5 && longitude <= -72;
}

/** Some dispatch settings express west longitude as a positive magnitude. */
export function dispatchOrigin(env: Record<string, string | undefined>) {
  const lat = env.BUSINESS_ORIGIN_LAT?.trim();
  const lng = env.BUSINESS_ORIGIN_LNG?.trim();
  if (!lat || !lng) return undefined;

  const latitude = Number(lat);
  const longitude = Number(lng);
  return {
    latitude,
    longitude: inGreaterMontreal(latitude, -longitude) ? -longitude : longitude,
  };
}
