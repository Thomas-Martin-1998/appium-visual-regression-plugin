'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { compareImages, pngSize } = require('./compare');

const FOLDERS = ['baseline', 'actual', 'diff'];
const HISTORY_FILE = 'history.json';

/** Make a user supplied name safe to use as a file or folder name. */
function safeName(value, what = 'name') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Visual regression ${what} must be a non-empty string`);
  }
  const cleaned = value.trim().replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_');
  return cleaned.slice(0, 150);
}

function newId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

class VisualStore {
  /**
   * @param {{basePath: string, historyLimit?: number}} opts
   */
  constructor({ basePath, historyLimit = 200 }) {
    this.basePath = path.resolve(basePath);
    this.historyLimit = historyLimit;
    /** @type {Map<string, Promise<unknown>>} per-project write queue */
    this._locks = new Map();
  }

  projectDir(project) {
    return path.join(this.basePath, safeName(project, 'project'));
  }

  /** Absolute path of an image, or null if folder/file are not valid. */
  imagePath(project, folder, file) {
    if (!FOLDERS.includes(folder)) return null;
    if (typeof file !== 'string' || !/^[\w.-]+\.png$/.test(file) || file.startsWith('.')) return null;
    return path.join(this.projectDir(project), folder, file);
  }

  /** Run fn while holding the project's lock, so concurrent sessions don't clobber history.json. */
  _withLock(project, fn) {
    const key = safeName(project, 'project');
    const prev = this._locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    this._locks.set(key, run);
    run.finally(() => {
      if (this._locks.get(key) === run) this._locks.delete(key);
    }).catch(() => {});
    return run;
  }

  async _ensureDirs(project) {
    const dir = this.projectDir(project);
    await Promise.all(FOLDERS.map((f) => fs.mkdir(path.join(dir, f), { recursive: true })));
    return dir;
  }

  async readHistory(project) {
    const file = path.join(this.projectDir(project), HISTORY_FILE);
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      return { project: safeName(project, 'project'), baselines: {}, checks: [], ...data };
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      return { project: safeName(project, 'project'), baselines: {}, checks: [] };
    }
  }

  async _writeHistory(project, history) {
    const file = path.join(this.projectDir(project), HISTORY_FILE);
    await writeAtomic(file, JSON.stringify(history, null, 2));
  }

  /** Drop entries beyond historyLimit and delete their actual/diff images. */
  async _prune(project, history) {
    if (history.checks.length <= this.historyLimit) return;
    const removed = history.checks.splice(this.historyLimit);
    const dir = this.projectDir(project);
    await Promise.all(
      removed.flatMap((c) => [
        c.actual && fs.rm(path.join(dir, 'actual', c.actual), { force: true }),
        c.diff && fs.rm(path.join(dir, 'diff', c.diff), { force: true }),
      ].filter(Boolean)),
    );
  }

  /**
   * Compare a screenshot with the baseline of `name` and record the result.
   * If there is no baseline yet, the screenshot becomes the baseline.
   *
   * @param {{project: string, name: string, png: Buffer, tolerance: number, threshold: number,
   *   sessionId?: string|null, meta?: Record<string, unknown>}} input
   */
  async check({ project, name, png, tolerance, threshold, sessionId = null, meta = {} }) {
    const projectName = safeName(project, 'project');
    const checkName = safeName(name, 'name');
    return this._withLock(projectName, async () => {
      const dir = await this._ensureDirs(projectName);
      const history = await this.readHistory(projectName);
      const id = newId();
      const baselineFile = `${checkName}.png`;
      const actualFile = `${checkName}__${id}.png`;
      const baselinePath = path.join(dir, 'baseline', baselineFile);
      const actualPath = path.join(dir, 'actual', actualFile);
      const timestamp = new Date().toISOString();

      await fs.writeFile(actualPath, png);

      /** @type {Record<string, any>} */
      const entry = {
        id,
        name: checkName,
        timestamp,
        sessionId,
        tolerance,
        threshold,
        actual: actualFile,
        baseline: baselineFile,
        diff: null,
        ...meta,
      };

      if (!(await exists(baselinePath))) {
        await fs.writeFile(baselinePath, png);
        history.baselines[checkName] = { updatedAt: timestamp, fromCheck: id };
        const { width, height } = pngSize(png);
        Object.assign(entry, {
          status: 'new',
          passed: true,
          diffPercent: 0,
          diffPixels: 0,
          totalPixels: width * height,
          width,
          height,
          sizeMismatch: false,
        });
      } else {
        const result = compareImages(await fs.readFile(baselinePath), png, { threshold });
        const passed = result.diffPercent <= tolerance && !result.sizeMismatch;
        let diffFile = null;
        if (result.diffPixels > 0) {
          diffFile = `${checkName}__${id}.png`;
          await fs.writeFile(path.join(dir, 'diff', diffFile), result.diffPng);
        }
        Object.assign(entry, {
          status: passed ? 'passed' : 'failed',
          passed,
          diffPercent: result.diffPercent,
          diffPixels: result.diffPixels,
          totalPixels: result.totalPixels,
          width: result.width,
          height: result.height,
          sizeMismatch: result.sizeMismatch,
          diff: diffFile,
        });
      }

      // remembers which baseline version this check was compared against
      entry.baselineAt = history.baselines[checkName]?.updatedAt ?? null;
      history.checks.unshift(entry);
      await this._prune(projectName, history);
      await this._writeHistory(projectName, history);

      return {
        ...entry,
        project: projectName,
        baselinePath,
        actualPath,
        diffPath: entry.diff ? path.join(dir, 'diff', entry.diff) : null,
      };
    });
  }

  /** Make the actual screenshot of a check the new baseline for its name. */
  async accept(project, checkId) {
    const projectName = safeName(project, 'project');
    return this._withLock(projectName, async () => {
      const history = await this.readHistory(projectName);
      const entry = history.checks.find((c) => c.id === checkId);
      if (!entry) {
        const err = new Error(`Check '${checkId}' not found in project '${projectName}'`);
        err.statusCode = 404;
        throw err;
      }
      const dir = await this._ensureDirs(projectName);
      const src = path.join(dir, 'actual', entry.actual);
      if (!(await exists(src))) {
        const err = new Error(`Actual screenshot for check '${checkId}' no longer exists`);
        err.statusCode = 410;
        throw err;
      }
      await fs.copyFile(src, path.join(dir, 'baseline', entry.baseline));
      const now = new Date().toISOString();
      entry.acceptedAt = now;
      history.baselines[entry.name] = { updatedAt: now, fromCheck: entry.id };
      await this._writeHistory(projectName, history);
      return entry;
    });
  }

  /** Projects found under basePath with a summary each. */
  async listProjects() {
    let dirents;
    try {
      dirents = await fs.readdir(this.basePath, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const projects = [];
    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      const dir = path.join(this.basePath, d.name);
      if (!(await exists(path.join(dir, HISTORY_FILE))) && !(await exists(path.join(dir, 'baseline')))) continue;
      const history = await this.readHistory(d.name);
      projects.push({
        name: d.name,
        checks: history.checks.length,
        baselines: Object.keys(history.baselines).length,
        lastRun: history.checks[0]?.timestamp ?? null,
        needsReview: unresolvedFailures(history).length,
      });
    }
    return projects.sort((a, b) => (b.lastRun ?? '').localeCompare(a.lastRun ?? ''));
  }
}

/** Latest check per name that failed and was not accepted afterwards. */
function unresolvedFailures(history) {
  const seen = new Set();
  const out = [];
  for (const c of history.checks) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    if (c.status === 'failed' && !c.acceptedAt) out.push(c);
  }
  return out;
}

module.exports = { VisualStore, safeName, unresolvedFailures, FOLDERS };
