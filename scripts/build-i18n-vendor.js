'use strict';

/**
 * Builds the offline FormatJS bundle used by the renderer.
 *
 * The output is deterministic for a fixed dependency set: no timestamps, no
 * source maps and stable esbuild options. Run with:
 *
 *   npm run i18n:build-vendor
 */

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'client', 'vendor', 'formatjs');
const OUT_FILE = path.join(OUT_DIR, 'intl-messageformat.mjs');

const BUNDLED_PACKAGES = [
  { name: 'intl-messageformat', dir: 'intl-messageformat', license: 'LICENSE.md' },
  { name: '@formatjs/icu-messageformat-parser', dir: '@formatjs/icu-messageformat-parser', license: 'LICENSE.md' },
  { name: '@formatjs/icu-skeleton-parser', dir: '@formatjs/icu-skeleton-parser', license: 'LICENSE.md' },
  { name: '@formatjs/fast-memoize', dir: '@formatjs/fast-memoize', license: 'LICENSE.md' }
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readPackage(pkg) {
  const file = path.join(ROOT, 'node_modules', ...pkg.dir.split('/'), 'package.json');
  if (!fs.existsSync(file)) {
    throw new Error('Package is not installed: ' + pkg.name + ' (run npm install)');
  }
  return readJson(file);
}

async function main() {
  const rootPkg = readJson(path.join(ROOT, 'package.json'));
  const declared = rootPkg.dependencies && rootPkg.dependencies['intl-messageformat'];
  if (!declared || /^[~^<>=*]/.test(declared)) {
    throw new Error('package.json must pin intl-messageformat to an exact version, got: ' + declared);
  }

  const versions = {};
  for (const pkg of BUNDLED_PACKAGES) {
    const installed = readPackage(pkg);
    if (pkg.name === 'intl-messageformat' && installed.version !== declared) {
      throw new Error(
        'Installed intl-messageformat ' + installed.version +
        ' does not match package.json pin ' + declared
      );
    }
    versions[pkg.name] = installed.version;
  }

  const result = await esbuild.build({
    stdin: {
      contents: "import IntlMessageFormat from 'intl-messageformat';\nexport default IntlMessageFormat;\n",
      resolveDir: ROOT,
      sourcefile: 'i18n-vendor-entry.mjs',
      loader: 'js'
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    legalComments: 'none',
    charset: 'ascii',
    logLevel: 'warning',
    outfile: OUT_FILE
  });

  const js = result.outputFiles[0].text.replace(/\r\n/g, '\n');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, js, 'utf8');

  const licenseLines = [
    'FormatJS offline bundle',
    'This directory contains third-party code bundled for offline use by the renderer.',
    '',
    'intl-messageformat is distributed under the BSD-3-Clause license.',
    'Bundled packages:',
    ...BUNDLED_PACKAGES.map((pkg) => '  - ' + pkg.name + '@' + versions[pkg.name]),
    '',
    'The license texts of the bundled packages are stored next to this file.',
    ''
  ];
  fs.writeFileSync(path.join(OUT_DIR, 'NOTICE.txt'), licenseLines.join('\n'), 'utf8');

  for (const pkg of BUNDLED_PACKAGES) {
    const src = path.join(ROOT, 'node_modules', ...pkg.dir.split('/'), pkg.license);
    if (!fs.existsSync(src)) {
      throw new Error('License file is missing: ' + src);
    }
    const destName = 'LICENSE-' + pkg.name.replace(/^@/, '').replace(/\//g, '-') + '.md';
    const text = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(path.join(OUT_DIR, destName), text, 'utf8');
  }

  const bytes = Buffer.byteLength(js, 'utf8');
  console.log('Built ' + path.relative(ROOT, OUT_FILE).replace(/\\/g, '/') + ' (' + bytes + ' bytes)');
  console.log('intl-messageformat@' + versions['intl-messageformat']);
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
