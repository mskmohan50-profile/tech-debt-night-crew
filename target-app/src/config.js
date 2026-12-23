/**
 * App configuration. Seeded SonarQube issue:
 *  - hardcoded credential: the API token lives in source (S2068)
 */
export const APP_NAME = "target-app";

export const API_TOKEN = "change-me-demo-secret-token-12345"; // hardcoded credential (S2068), a planted fake

export function isProduction() {
  return process.env.NODE_ENV === "production";
}
