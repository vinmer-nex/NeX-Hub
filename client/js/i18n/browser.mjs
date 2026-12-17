/**
 * Renderer adapter.
 *
 * Imports the offline FormatJS bundle (no network at import time) and loads
 * locale catalogs through fetch only when loadBrowserI18n() is called.
 */

import IntlMessageFormat from '../../vendor/formatjs/intl-messageformat.mjs';
import {
  CatalogError,
  fetchManifest,
  createFetchCatalogReader,
  loadLocaleData
} from './catalog.mjs';
import { createI18n } from './core.mjs';

export async function loadBrowserI18n(options = {}) {
  const baseUrl = options.baseUrl || '/locales';
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  const manifest = await fetchManifest({ baseUrl, fetchImpl });
  const readCatalog = createFetchCatalogReader({ baseUrl, fetchImpl });
  const loaded = await loadLocaleData({
    manifest,
    locale: options.locale || manifest.fallbackLocale,
    readCatalog
  });

  return createI18n({
    loaded,
    IntlMessageFormat,
    ...options
  });
}

export { CatalogError };
