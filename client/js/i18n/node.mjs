/**
 * Node/main-process adapter.
 *
 * Reads catalogs from client/locales with fs and uses the same fixed
 * intl-messageformat package version as the renderer bundle. Intended for the
 * main-process language runtime (stage 2) and for tests.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CatalogError,
  normalizeManifest,
  loadLocaleData
} from './catalog.mjs';
import { createI18n } from './core.mjs';

export const DEFAULT_LOCALES_DIR = fileURLToPath(new URL('../../locales/', import.meta.url));

async function loadDefaultMessageFormat() {
  const mod = await import('intl-messageformat');
  const ctor = mod.IntlMessageFormat || mod.default;
  if (typeof ctor !== 'function') {
    throw new CatalogError('DEPENDENCY_MISSING', 'intl-messageformat did not export IntlMessageFormat');
  }
  return ctor;
}

export async function loadI18nFromDisk(options = {}) {
  const localesDir = options.localesDir || DEFAULT_LOCALES_DIR;
  const manifestPath = path.join(localesDir, 'manifest.json');

  let manifestText;
  try {
    manifestText = await fs.readFile(manifestPath, 'utf8');
  } catch (error) {
    throw new CatalogError(
      'MANIFEST_MISSING',
      'Failed to read locale manifest: ' + manifestPath + ': ' + (error && error.message ? error.message : String(error)),
      { file: manifestPath, cause: error }
    );
  }

  let manifestRaw;
  try {
    manifestRaw = JSON.parse(manifestText.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new CatalogError(
      'MANIFEST_INVALID',
      manifestPath + ': failed to parse JSON: ' + (error && error.message ? error.message : String(error)),
      { file: manifestPath, cause: error }
    );
  }
  const manifest = normalizeManifest(manifestRaw, manifestPath);

  const readCatalog = async (locale, namespace) => {
    const file = path.join(localesDir, locale, namespace + '.json');
    let text;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        throw new CatalogError(
          'CATALOG_MISSING',
          'Catalog file not found: ' + file,
          { locale, namespace, file }
        );
      }
      throw new CatalogError(
        'CATALOG_READ_FAILED',
        'Failed to read catalog ' + file + ': ' + (error && error.message ? error.message : String(error)),
        { locale, namespace, file, cause: error }
      );
    }
    return text;
  };

  const loaded = await loadLocaleData({
    manifest,
    locale: options.locale || manifest.fallbackLocale,
    readCatalog
  });

  const IntlMessageFormat = options.IntlMessageFormat || await loadDefaultMessageFormat();

  return createI18n({
    loaded,
    IntlMessageFormat,
    ...options
  });
}

export { CatalogError };
