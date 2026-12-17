import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const FIXTURES = path.join(HERE, 'fixtures');
export const REAL_LOCALES_DIR = path.join(ROOT, 'client', 'locales');

export function fixturePath(...parts) {
  return path.join(FIXTURES, ...parts);
}
