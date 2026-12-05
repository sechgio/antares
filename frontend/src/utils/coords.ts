type ParsedCoords = { lat: string; lon: string };

const COORD_PART = /^-?\d+(\.\d+)?$/;

export function isValidCoord(value: string): boolean {
  return COORD_PART.test(value.trim());
}

export function hasValidCoordinates(lat: string, lon: string): boolean {
  return isValidCoord(lat) && isValidCoord(lon) && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lon)) <= 180;
}

export function parseCombinedCoords(value: string): ParsedCoords | null {
  const commaIndex = value.indexOf(',');
  if (commaIndex === -1) return null;

  const latPart = value.slice(0, commaIndex).trim();
  const lonPart = value.slice(commaIndex + 1).trim();
  if (!hasValidCoordinates(latPart, lonPart)) return null;

  return { lat: latPart, lon: lonPart };
}
