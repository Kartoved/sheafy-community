/** Public build metadata only; no credentials belong in VITE_* variables. */
export const IS_TEST_BUILD = import.meta.env.VITE_SHEAFY_TEST === '1';
export const BUILD_ID = import.meta.env.VITE_SHEAFY_BUILD_ID || 'local';
export const APP_NAME = IS_TEST_BUILD ? 'Sheafy Test' : 'Sheafy';

// The production repository and the public source snapshot have independent histories.
const sourceUrl = import.meta.env.VITE_SOURCE_URL ?? '';
export const BUILD_SOURCE_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/[0-9a-f]{40}$/i.test(sourceUrl)
  ? sourceUrl : '';
