/**
 * Small schema introspection used by the settings API, so the client can show
 * a live version marker without duplicating constants.
 */
import { CONFIG_VERSION, GROUP_LOADING_VALUES } from "./schema.js";

export function schemaSnapshot() {
  return {
    version: CONFIG_VERSION,
    loading: [...GROUP_LOADING_VALUES],
  };
}
