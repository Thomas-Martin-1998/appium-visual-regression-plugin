'use strict';

/**
 * Manual end-to-end check against a running Appium server that has this plugin and
 * @appium/fake-driver installed:
 *
 *   appium --use-plugins=visual-regression --port 4723
 *   APPIUM_PORT=4723 node test/e2e.js
 *
 * It runs a check twice (new baseline, then pass), tampers with the baseline to force a failure,
 * accepts the failure via the dashboard API and checks again.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PNG } = require('pngjs');
const { remote } = require('webdriverio');

const port = Number(process.env.APPIUM_PORT ?? 4723);
const origin = `http://127.0.0.1:${port}`;
const projectCap = process.env.VR_PROJECT ?? 'E2E Demo';
const project = projectCap.replace(/[^\w.-]+/g, '_');

async function main() {
  const driver = await remote({
    hostname: '127.0.0.1',
    port,
    logLevel: 'warn',
    capabilities: {
      platformName: 'Fake',
      'appium:automationName': 'Fake',
      'appium:deviceName': 'Fake Phone',
      'appium:app': require.resolve('@appium/fake-driver/test/fixtures/app.xml'),
      'appium:visualProject': projectCap,
      'appium:visualRun': 'e2e-run',
    },
  });

  // the command as `driver.visualRegressionCheck(screen, device, tolerance)`
  driver.addCommand('visualRegressionCheck', function (screen, device, tolerance) {
    return this.execute('visual: check', { screen, device, tolerance });
  });
  const device = 'Fake Phone 15';

  try {
    const screen = `home-${Date.now()}`;
    const first = await driver.visualRegressionCheck(screen, device);
    console.log('first ', first.status, first.diffPercent);
    assert.equal(first.status, 'new');
    assert.equal(first.project, project);
    assert.equal(first.name, `${screen}-Fake_Phone_15`);
    assert.equal(path.basename(first.baselinePath), `${screen}-Fake_Phone_15.png`);
    const hist = await (await fetch(`${origin}/visual-regression/api/projects/${project}`)).json();
    assert.equal(hist.checks.find((c) => c.id === first.id).run, 'e2e-run');

    // REST endpoint variant
    const res = await fetch(`${origin}/session/${driver.sessionId}/visual-regression/check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ screen, device }),
    });
    const second = (await res.json()).value;
    console.log('second', second.status, second.diffPercent);
    assert.equal(second.status, 'passed');

    // tamper with the baseline: paint a block so the next check fails
    const png = PNG.sync.read(await fs.readFile(first.baselinePath));
    for (let y = 0; y < Math.floor(png.height / 4); y++) {
      for (let x = 0; x < Math.floor(png.width / 3); x++) {
        const i = (y * png.width + x) * 4;
        png.data[i] = 220; png.data[i + 1] = 40; png.data[i + 2] = 160; png.data[i + 3] = 255;
      }
    }
    await fs.writeFile(first.baselinePath, PNG.sync.write(png));

    const third = await driver.visualRegressionCheck(screen, device);
    console.log('third ', third.status, third.diffPercent, third.dashboardUrl);
    assert.equal(third.status, 'failed');
    assert.ok(third.diffPath && (await fs.stat(third.diffPath)).size > 0);
    assert.equal(path.basename(path.dirname(third.diffPath)), 'diff');

    // dashboard + API on the Appium port
    const page = await fetch(`${origin}/visual-regression/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Visual Regression/);
    const projects = await (await fetch(`${origin}/visual-regression/api/projects`)).json();
    assert.ok(projects.projects.some((p) => p.name === project && p.needsReview >= 1));
    const img = await fetch(`${origin}/visual-regression/images/${project}/diff/${path.basename(third.diffPath)}`);
    assert.equal(img.headers.get('content-type'), 'image/png');
    const bad = await fetch(`${origin}/visual-regression/images/${project}/diff/..%2F..%2Fhistory.json`);
    assert.equal(bad.status, 400);

    // tolerance is a command argument
    const tolerant = await driver.visualRegressionCheck(screen, device, 50);
    console.log('tol50 ', tolerant.status, tolerant.diffPercent, tolerant.tolerance);
    assert.equal(tolerant.status, 'passed');
    assert.equal(tolerant.tolerance, 50);
    await assert.rejects(driver.visualRegressionCheck(screen, device, 150), /between 0 and 100/);

    if (process.env.KEEP_FAILED) return; // leave a failure to look at in the dashboard

    const accepted = await fetch(`${origin}/visual-regression/api/projects/${project}/checks/${third.id}/accept`, {
      method: 'POST',
    });
    assert.equal(accepted.status, 200);
    const fourth = await driver.visualRegressionCheck(screen, device);
    console.log('fourth', fourth.status, fourth.diffPercent);
    assert.equal(fourth.status, 'passed');
    console.log('e2e OK');
  } finally {
    await driver.deleteSession();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
