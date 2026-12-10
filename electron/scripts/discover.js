const fs = require('fs');
const path = require('path');

const MAX_FILE_SIZE = 2 * 1024 * 1024;
const MAX_COMMAND_LENGTH = 4000;
const MAX_NAME_LENGTH = 80;
const MAX_COMMANDS = 500;

const MAKE_CANDIDATES = ['Makefile', 'makefile', 'GNUmakefile'];
const COMPOSE_CANDIDATES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];

function listRootFiles(root) {
  const files = new Map();
  try {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) files.set(entry.name.toLowerCase(), entry.name);
    }
  } catch (e) {
    // Папка недоступна — вернём пустой список, ошибку обработает scan().
  }
  return files;
}

function findFile(rootFiles, candidates) {
  for (const candidate of candidates) {
    const actual = rootFiles.get(candidate.toLowerCase());
    if (actual) return actual;
  }
  return null;
}

function readText(root, fileName) {
  const fullPath = path.join(root, fileName);
  let stat;
  try {
    stat = fs.statSync(fullPath);
  } catch (e) {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_FILE_SIZE) return null;
  try {
    return fs.readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, '');
  } catch (e) {
    return null;
  }
}

function clip(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function cliArg(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (/^[A-Za-z0-9_@./:\\-]+$/.test(raw)) return raw;
  return '"' + raw.replace(/"/g, '') + '"';
}

function normalizeKey(command, workdir) {
  return String(command || '').trim().replace(/\s+/g, ' ') + '\u0000' +
    String(workdir || '').trim().replace(/\\/g, '/').toLowerCase();
}

function createCollector() {
  const commands = [];
  const seen = new Set();

  function add(item) {
    if (commands.length >= MAX_COMMANDS) return false;

    const name = clip(item && item.name, MAX_NAME_LENGTH);
    const command = clip(item && item.command, MAX_COMMAND_LENGTH);
    const workdir = String((item && item.workdir) || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const source = clip(item && item.source, 260);
    if (!name || !command) return false;

    const key = normalizeKey(command, workdir);
    if (seen.has(key)) return false;
    seen.add(key);

    commands.push({
      name,
      command,
      workdir,
      source,
      sourceLabel: clip(item && item.sourceLabel, 80) || source
    });
    return true;
  }

  return { commands, add };
}

function detectNodeRunner(rootFiles) {
  if (rootFiles.has('pnpm-lock.yaml')) return { label: 'pnpm', run: 'pnpm run' };
  if (rootFiles.has('yarn.lock')) return { label: 'yarn', run: 'yarn run' };
  if (rootFiles.has('bun.lockb') || rootFiles.has('bun.lock')) return { label: 'bun', run: 'bun run' };
  return { label: 'npm', run: 'npm run' };
}

function parsePackageJson(text, fileName, runner, add) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch (e) {
    return;
  }
  if (!pkg || typeof pkg !== 'object') return;

  const scripts = pkg.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return;

  for (const name of Object.keys(scripts)) {
    if (!String(name).trim()) continue;
    add({
      name: runner.label + ': ' + name,
      command: runner.run + ' ' + cliArg(name),
      source: fileName,
      sourceLabel: runner.label + ' scripts'
    });
  }
}

function parseComposerJson(text, fileName, add) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return;
  }
  if (!data || typeof data !== 'object') return;

  const scripts = data.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return;

  for (const name of Object.keys(scripts)) {
    if (!String(name).trim()) continue;
    add({
      name: 'composer: ' + name,
      command: 'composer run ' + cliArg(name),
      source: fileName,
      sourceLabel: 'composer scripts'
    });
  }
}

function parseMakefile(text, fileName, add) {
  const lines = String(text).split(/\r?\n/);

  for (const raw of lines) {
    if (!raw || raw.charAt(0) === '\t' || raw.charAt(0) === '#') continue;

    const line = raw.replace(/\s+#.*$/, '');
    const match = line.match(/^([A-Za-z0-9_][A-Za-z0-9_.\/-]*)\s*:(?!=)/);
    if (!match) continue;

    const target = match[1];
    // Служебные цели и шаблоны Make не запускаются как обычные команды.
    if (target.charAt(0) === '.' || target.indexOf('%') !== -1) continue;

    add({
      name: 'make: ' + target,
      command: 'make ' + cliArg(target),
      source: fileName,
      sourceLabel: 'make targets'
    });
  }
}

function stripTomlComment(line) {
  let quote = null;
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\' && quote === '"') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }

  return line;
}

function unquoteTomlKey(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (value.length >= 2) {
    const first = value.charAt(0);
    const last = value.charAt(value.length - 1);
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

function parseTomlSections(text) {
  const sections = [];
  let current = null;

  const lines = String(text).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    let match = line.match(/^\[\[(.+)\]\]$/);
    if (match) {
      current = { name: match[1].trim(), values: [] };
      sections.push(current);
      continue;
    }

    match = line.match(/^\[(.+)\]$/);
    if (match) {
      current = { name: match[1].trim(), values: [] };
      sections.push(current);
      continue;
    }

    if (!current) continue;

    match = line.match(/^("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_.-]+)\s*=\s*(.*)$/);
    if (!match) continue;

    current.values.push({
      key: unquoteTomlKey(match[1]),
      raw: match[2].trim()
    });
  }

  return sections;
}

function tomlStringValue(raw) {
  const value = String(raw == null ? '' : raw).trim();
  const match = value.match(/^"((?:[^"\\]|\\.)*)"|^'([^']*)'/);
  if (!match) return '';
  return match[1] !== undefined ? match[1] : match[2];
}

function pythonModuleFromEntry(raw) {
  const target = tomlStringValue(raw);
  if (!target) return '';
  const moduleName = target.split(':')[0].trim();
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(moduleName) ? moduleName : '';
}

function parsePyproject(text, fileName, add) {
  const sections = parseTomlSections(text);
  const pdmReserved = new Set(['env', 'env_file', 'working_dir', 'shell']);

  for (const section of sections) {
    const name = section.name;

    if (name === 'tool.poetry.scripts') {
      for (const entry of section.values) {
        if (!entry.key) continue;
        add({
          name: 'poetry: ' + entry.key,
          command: 'poetry run ' + cliArg(entry.key),
          source: fileName,
          sourceLabel: 'poetry scripts'
        });
      }
      continue;
    }

    if (name === 'tool.poe.tasks') {
      for (const entry of section.values) {
        if (!entry.key) continue;
        add({
          name: 'poe: ' + entry.key,
          command: 'poe ' + cliArg(entry.key),
          source: fileName,
          sourceLabel: 'poe tasks'
        });
      }
      continue;
    }

    if (name.indexOf('tool.poe.tasks.') === 0) {
      const taskName = name.slice('tool.poe.tasks.'.length).trim();
      if (!taskName) continue;
      add({
        name: 'poe: ' + taskName,
        command: 'poe ' + cliArg(taskName),
        source: fileName,
        sourceLabel: 'poe tasks'
      });
      continue;
    }

    if (name === 'tool.pdm.scripts') {
      for (const entry of section.values) {
        if (!entry.key || entry.key.charAt(0) === '_' || pdmReserved.has(entry.key)) continue;
        add({
          name: 'pdm: ' + entry.key,
          command: 'pdm run ' + cliArg(entry.key),
          source: fileName,
          sourceLabel: 'pdm scripts'
        });
      }
      continue;
    }

    if (name === 'project.scripts') {
      for (const entry of section.values) {
        if (!entry.key) continue;
        const moduleName = pythonModuleFromEntry(entry.raw);
        add({
          name: 'python: ' + entry.key,
          command: moduleName ? 'python -m ' + moduleName : 'python -m ' + entry.key,
          source: fileName,
          sourceLabel: 'project scripts'
        });
      }
    }
  }
}

function parseCargo(text, fileName, add) {
  const sections = parseTomlSections(text);
  let packageName = '';
  const bins = [];

  for (const section of sections) {
    if (section.name === 'package') {
      const nameEntry = section.values.find(function(entry) { return entry.key === 'name'; });
      if (nameEntry) packageName = tomlStringValue(nameEntry.raw);
    } else if (section.name === 'bin') {
      const nameEntry = section.values.find(function(entry) { return entry.key === 'name'; });
      const binName = nameEntry ? tomlStringValue(nameEntry.raw) : '';
      if (binName) bins.push(binName);
    }
  }

  add({
    name: 'cargo: build',
    command: 'cargo build',
    source: fileName,
    sourceLabel: 'cargo'
  });
  add({
    name: 'cargo: run',
    command: 'cargo run',
    source: fileName,
    sourceLabel: 'cargo'
  });
  add({
    name: 'cargo: test',
    command: 'cargo test',
    source: fileName,
    sourceLabel: 'cargo'
  });

  for (const binName of bins) {
    if (binName === packageName) continue;
    add({
      name: 'cargo: run ' + binName,
      command: 'cargo run --bin ' + cliArg(binName),
      source: fileName,
      sourceLabel: 'cargo binaries'
    });
  }
}

function parseCompose(text, fileName, add) {
  if (!/^\s*services\s*:/m.test(String(text || ''))) return;

  add({
    name: 'compose: up',
    command: 'docker compose up -d',
    source: fileName,
    sourceLabel: 'docker compose'
  });
  add({
    name: 'compose: down',
    command: 'docker compose down',
    source: fileName,
    sourceLabel: 'docker compose'
  });
  add({
    name: 'compose: logs',
    command: 'docker compose logs -f',
    source: fileName,
    sourceLabel: 'docker compose'
  });
}

function scanFolder(folderPath) {
  const root = path.resolve(String(folderPath || ''));
  let stat;
  try {
    stat = fs.statSync(root);
  } catch (e) {
    stat = null;
  }

  if (!stat || !stat.isDirectory()) {
    const err = new Error('Папка проекта не найдена. Выберите её заново во вкладке «Файлы».');
    err.code = 'FOLDER_MISSING';
    throw err;
  }

  const rootFiles = listRootFiles(root);
  const collector = createCollector();
  const scanned = [];

  function scanFile(candidates, label, parser, extra) {
    const fileName = findFile(rootFiles, candidates);
    if (!fileName) {
      scanned.push({ file: candidates[0], label: label, found: false, count: 0 });
      return;
    }

    const before = collector.commands.length;
    const text = readText(root, fileName);
    if (text != null) {
      parser(text, fileName, collector.add, extra);
    }
    scanned.push({
      file: fileName,
      label: label,
      found: true,
      count: collector.commands.length - before
    });
  }

  const nodeRunner = detectNodeRunner(rootFiles);
  scanFile(['package.json'], nodeRunner.label + ' scripts', function(text, fileName, add) {
    parsePackageJson(text, fileName, nodeRunner, add);
  });

  scanFile(MAKE_CANDIDATES, 'Makefile', parseMakefile);
  scanFile(['composer.json'], 'composer.json', parseComposerJson);
  scanFile(['pyproject.toml'], 'pyproject.toml', parsePyproject);
  scanFile(['Cargo.toml'], 'Cargo.toml', parseCargo);
  scanFile(COMPOSE_CANDIDATES, 'docker-compose.yml', parseCompose);

  return {
    folder: root,
    commands: collector.commands,
    scanned: scanned
  };
}

module.exports = {
  scanFolder: scanFolder,
  normalizeKey: normalizeKey
};
