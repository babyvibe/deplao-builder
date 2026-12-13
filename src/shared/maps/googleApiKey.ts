/**
 * Google Maps Platform API key shape, shared by the Ship Nhanh settings form (renderer) and the geocoder (main).
 * Pure: never logs or stores the key.
 */

/** Google API key shape (AIza + 35 characters); anything else is refused before a request is spent. */
export function looksLikeGoogleApiKey(key: string): boolean {
  return /^AIza[0-9A-Za-z_-]{35}$/.test(String(key || '').trim());
}

/** Google Cloud pages the setup guide links to (opened in the OS browser). */
export const GOOGLE_CLOUD_CONSOLE_URL = 'https://console.cloud.google.com/';
export const GOOGLE_GEOCODING_API_URL = 'https://console.cloud.google.com/apis/library/geocoding-backend.googleapis.com';
export const GOOGLE_CREDENTIALS_URL = 'https://console.cloud.google.com/apis/credentials';
export const GOOGLE_BILLING_URL = 'https://console.cloud.google.com/billing';
