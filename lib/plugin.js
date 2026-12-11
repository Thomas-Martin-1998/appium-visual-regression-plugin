'use strict';

const path = require('node:path');
const { BasePlugin } = require('appium/plugin');
const schema = require('./schema');
const { VisualStore, safeName, unresolvedFailures } = require('./store');

const PLUGIN_NAME = 'visual-regression';
const ROUTE = '/visual-regression';
const DASHBOARD_HTML = path.join(__dirname, '..', 'dashboard', 'index.html');

const DEFAULTS = Object.fromEntries(
  Object.entries(schema.properties).map(([key, prop]) => [key, prop.default]),
);

/** Plugin settings merged over schema defaults. */
function resolveSettings(pluginArgs = {}) {
  const settings = { ...DEFAULTS };
  for (const [key, value] of Object.entries(pluginArgs ?? {})) {
    if (value !== undefined && value !== null) settings[key] = value;
  }
  return settings;
}

/** One store per base path, shared by all sessions and the dashboard routes. */
const stores = new Map();
function getStore(settings) {
  const basePath = path.resolve(settings.basePath);
  let store = stores.get(basePath);
  if (!store) {
    store = new VisualStore({ basePath, historyLimit: settings.historyLimit });
    stores.set(basePath, store);
  }
  store.historyLimit = settings.historyLimit;
  return store;
}

/** Set by updateServer so check results can link to the dashboard. */
let dashboardOrigin = null;

function toNumber(value, fallback, what) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Visual regression ${what} must be a number, got '${value}'`);
  return n;
}

const CHECK_PARAMS = {
  required: ['screen', 'device'],
  optional: ['tolerance', 'project', 'threshold'],
};

class VisualRegressionPlugin extends BasePlugin {
  static newMethodMap = {
    '/session/:sessionId/visual-regression/check': {
      POST: {
        command: 'visualRegressionCheck',
        payloadParams: CHECK_PARAMS,
      },
    },
  };

  static executeMethodMap = {
    'visual: check': {
      command: 'visualRegressionCheck',
      params: CHECK_PARAMS,
    },
  };

  /**
   * Takes a screenshot, compares it with the baseline and returns the difference.
   * Images are named `<screen>-<device>`; the first check of a name stores the screenshot as
   * baseline (status 'new').
   *
   * @param {Function} next
   * @param {any} driver
   * @param {string} screen screen name, e.g. 'login'
   * @param {string} device device name, e.g. 'iPhone 15'
   * @param {number} [tolerance] allowed % of differing pixels (0-100), default 0
   * @param {string} [project] overrides capability `appium:visualProject` and the plugin setting
   * @param {number} [threshold] pixelmatch colour threshold 0..1
   */
  async visualRegressionCheck(next, driver, screen, device, tolerance, project, threshold) {
    const screenName = safeName(screen, 'screen');
    const deviceName = safeName(device, 'device');
    const name = `${screenName}-${deviceName}`;
    const settings = resolveSettings(this.cliArgs);
    const projectName =
      project || driver?.caps?.visualProject || driver?.opts?.visualProject || settings.project;
    const tol = toNumber(tolerance, 0, 'tolerance');
    if (tol < 0 || tol > 100) throw new Error(`Visual regression tolerance must be between 0 and 100, got ${tol}`);
    const thr = toNumber(threshold, settings.threshold, 'threshold');

    const base64 = await driver.getScreenshot();
    const png = Buffer.from(base64, 'base64');

    const result = await getStore(settings).check({
      project: projectName,
      name,
      png,
      tolerance: tol,
      threshold: thr,
      sessionId: driver?.sessionId ?? null,
      meta: {
        screen: screenName,
        device: deviceName,
        platformName: driver?.caps?.platformName ?? null,
        // optional name grouping the checks of one test run (e.g. a CI build); see README
        run: driver?.caps?.visualRun ?? driver?.opts?.visualRun ?? null,
      },
    });

    const dashboardUrl = dashboardOrigin
      ? `${dashboardOrigin}${ROUTE}/#project=${encodeURIComponent(result.project)}&check=${result.id}`
      : null;
    this.log.info(
      `[${result.project}/${result.name}] ${result.status}: ${result.diffPercent}% different` +
        (dashboardUrl && result.status === 'failed' ? ` - review at ${dashboardUrl}` : ''),
    );

    return {
      id: result.id,
      project: result.project,
      name: result.name,
      screen: screenName,
      device: deviceName,
      status: result.status,
      passed: result.passed,
      diffPercent: result.diffPercent,
      diffPixels: result.diffPixels,
      totalPixels: result.totalPixels,
      tolerance: tol,
      sizeMismatch: result.sizeMismatch,
      baselinePath: result.baselinePath,
      actualPath: result.actualPath,
      diffPath: result.diffPath,
      dashboardUrl,
    };
  }

  /** Route `driver.execute('visual: check', {...})` to the plugin. */
  async execute(next, driver, script, args) {
    return await this.executeMethod(next, driver, script, args);
  }

  /** Adds the dashboard and its API to the Appium server (same port). */
  static async updateServer(app, httpServer, cliArgs) {
    const settings = resolveSettings(cliArgs?.plugin?.[PLUGIN_NAME]);
    const store = getStore(settings);

    const host = !cliArgs?.address || cliArgs.address === '0.0.0.0' || cliArgs.address === '::' ? 'localhost' : cliArgs.address;
    const port = cliArgs?.port ?? 4723;
    dashboardOrigin = `http://${host.includes(':') ? `[${host}]` : host}:${port}`;

    const sendError = (res, err) => {
      res.status(err.statusCode ?? 500).json({ error: err.message });
    };

    app.get(ROUTE, (req, res) => {
      // relative asset/API paths in the page need the trailing slash
      if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect(`${ROUTE}/`);
      // dotfiles: 'allow' because Appium's home is usually ~/.appium, and Express refuses any path
      // with a dot folder in it otherwise
      res.sendFile(DASHBOARD_HTML, { dotfiles: 'allow' });
    });

    app.get(`${ROUTE}/api/config`, (req, res) => {
      res.json({ basePath: store.basePath, defaultProject: settings.project });
    });

    app.get(`${ROUTE}/api/projects`, async (req, res) => {
      try {
        res.json({ projects: await store.listProjects(), defaultProject: settings.project });
      } catch (err) {
        sendError(res, err);
      }
    });

    app.get(`${ROUTE}/api/projects/:project`, async (req, res) => {
      try {
        const history = await store.readHistory(req.params.project);
        res.json({ ...history, needsReview: unresolvedFailures(history).map((c) => c.id) });
      } catch (err) {
        sendError(res, err);
      }
    });

    app.post(`${ROUTE}/api/projects/:project/checks/:id/accept`, async (req, res) => {
      try {
        const entry = await store.accept(req.params.project, req.params.id);
        res.json({ accepted: entry });
      } catch (err) {
        sendError(res, err);
      }
    });

    app.get(`${ROUTE}/images/:project/:folder/:file`, (req, res) => {
      let file;
      try {
        file = store.imagePath(req.params.project, req.params.folder, req.params.file);
      } catch {
        file = null;
      }
      if (!file) return res.status(400).json({ error: 'Invalid image path' });
      res.set('Cache-Control', 'no-cache');
      // file names are already sanitised by imagePath; basePath itself may contain a dot folder
      res.sendFile(file, { dotfiles: 'allow' }, (err) => {
        if (err && !res.headersSent) res.status(404).json({ error: 'Image not found' });
      });
    });
  }
}

module.exports = { VisualRegressionPlugin, resolveSettings };
module.exports.default = VisualRegressionPlugin;
