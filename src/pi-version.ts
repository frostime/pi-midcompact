/** Oldest Pi release that supports extension-managed on-demand tool activation. */
export const MINIMUM_PI_VERSION = "1.6.0";

/** Compare only the numeric major.minor.patch prefix; unparsable input is treated as supported. */
export function isVersionBelow(version: string, minimum: string): boolean {
  const current = parseVersionPrefix(version);
  const required = parseVersionPrefix(minimum);
  if (!current || !required) return false;
  for (let index = 0; index < 3; index++) {
    if (current[index] !== required[index]) return current[index] < required[index];
  }
  return false;
}

function parseVersionPrefix(version: string): [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
