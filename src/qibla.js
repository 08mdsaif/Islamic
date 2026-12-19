const degreesToRadians = Math.PI / 180;
const radiansToDegrees = 180 / Math.PI;

function normalizeDegrees(degrees) {
  return ((degrees % 360) + 360) % 360;
}

export function computeQiblaBearing(latitude, longitude) {
  const kaabaLatitude = 21.4225 * degreesToRadians;
  const kaabaLongitude = 39.8262 * degreesToRadians;
  const userLatitude = latitude * degreesToRadians;
  const userLongitude = longitude * degreesToRadians;
  const longitudeDifference = kaabaLongitude - userLongitude;
  const y = Math.sin(longitudeDifference);
  const x = Math.cos(userLatitude) * Math.tan(kaabaLatitude) -
    Math.sin(userLatitude) * Math.cos(longitudeDifference);
  return Number(normalizeDegrees(Math.atan2(y, x) * radiansToDegrees).toFixed(1));
}

export function getCardinalDirection(degrees) {
  const directions = [
    { hi: 'उत्तर (N)', ur: 'شمال (N)', en: 'North (N)' },
    { hi: 'उत्तर-पूर्व (NE)', ur: 'شمال مشرق (NE)', en: 'NE' },
    { hi: 'पूर्व (E)', ur: 'مشرق (E)', en: 'East (E)' },
    { hi: 'दक्षिण-पूर्व (SE)', ur: 'جنوب مشرق (SE)', en: 'SE' },
    { hi: 'दक्षिण (S)', ur: 'جنوب (S)', en: 'South (S)' },
    { hi: 'दक्षिण-पश्चिम (SW)', ur: 'جنوب مغرب (SW)', en: 'SW' },
    { hi: 'पश्चिम (W)', ur: 'مغرب (W)', en: 'West (W)' },
    { hi: 'उत्तर-पश्चिम (NW)', ur: 'شمال مغرب (NW)', en: 'NW' }
  ];
  return directions[Math.round(normalizeDegrees(degrees) / 45) % directions.length];
}

export function getCompassHeading(event, screenAngle = 0) {
  if (Number.isFinite(event.webkitCompassHeading)) {
    if (Number.isFinite(event.webkitCompassAccuracy) && event.webkitCompassAccuracy < 0) {
      return null;
    }
    return normalizeDegrees(event.webkitCompassHeading);
  }
  if (
    !Number.isFinite(event.alpha) ||
    (event.absolute !== true && event.type !== 'deviceorientationabsolute')
  ) {
    return null;
  }
  return normalizeDegrees(360 - event.alpha + screenAngle);
}
