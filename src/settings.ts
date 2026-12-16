export const MIDCOMPACT_SETTINGS_KEY = "npm:pi-midcompact";
export const ACTIVATE_TOOLS_ON_DEMAND_KEY = "activateToolsOnDemand";

export interface MidcompactSettings {
  activateToolsOnDemand: boolean;
}

export const DEFAULT_MIDCOMPACT_SETTINGS: MidcompactSettings = {
  activateToolsOnDemand: true,
};

export function readMidcompactSettings(settings: unknown): {
  settings: MidcompactSettings;
  invalid: boolean;
} {
  const namespace = settings && typeof settings === "object"
    ? (settings as Record<string, unknown>)[MIDCOMPACT_SETTINGS_KEY]
    : undefined;
  if (namespace === undefined) {
    return { settings: { ...DEFAULT_MIDCOMPACT_SETTINGS }, invalid: false };
  }
  if (!namespace || typeof namespace !== "object" || Array.isArray(namespace)) {
    return { settings: { ...DEFAULT_MIDCOMPACT_SETTINGS }, invalid: true };
  }
  const value = (namespace as Record<string, unknown>)[ACTIVATE_TOOLS_ON_DEMAND_KEY];
  if (value === undefined) {
    return { settings: { ...DEFAULT_MIDCOMPACT_SETTINGS }, invalid: false };
  }
  if (typeof value === "boolean") {
    return { settings: { activateToolsOnDemand: value }, invalid: false };
  }
  return { settings: { ...DEFAULT_MIDCOMPACT_SETTINGS }, invalid: true };
}
