# appium-visual-regression-plugin

Simple visual regression for Appium 2 / 3.

- **`VisualRegressionCheck`** – a new driver command: takes a screenshot, compares it with the baseline, returns the % difference and writes a diff image.
- **Dashboard** on the Appium port (`http://localhost:4723/visual-regression/`): baseline on the left, actual on the right (toggle to the diff), accept the actual as the new baseline, browse history per project.
- Screenshots live in three folders per project: `baseline`, `actual`, `diff`.

## Install

```bash
appium plugin install --source=npm appium-visual-regression-plugin
# or, from a local checkout
appium plugin install --source=local /path/to/VisualRegressionPlugin
```

Start Appium with the plugin enabled:

```bash
appium --use-plugins=visual-regression
```

## Settings

Put them in your Appium config file (`.appiumrc.json`, `appium --config <file>`):

```json
{
  "server": {
    "use-plugins": ["visual-regression"],
    "plugin": {
      "visual-regression": {
        "basePath": "./visual-regression",
        "project": "MyApp",
        "threshold": 0.1,
        "historyLimit": 200
      }
    }
  }
}
```

or on the command line: `--plugin-visual-regression-base-path=/data/vr --plugin-visual-regression-project=MyApp`.

| Setting | Default | Meaning |
|---|---|---|
| `basePath` | `./visual-regression` | Root folder for screenshots. Relative to the directory Appium is started from. |
| `project` | `default` | Default project name. |
| `threshold` | `0.1` | Per-pixel colour sensitivity (pixelmatch), 0 = exact. |
| `historyLimit` | `200` | History entries kept per project; older entries and their actual/diff images are deleted. |

The project can also be set per session with the capability `appium:visualProject`, or per check with the `project` argument. Precedence: check argument → capability → plugin setting.

### Folder layout

```
<basePath>/<project>/
  baseline/<screen>-<device>.png               current baseline
  actual/<screen>-<device>__<checkId>.png      screenshot of each run
  diff/<screen>-<device>__<checkId>.png        diff image (only when pixels differ)
  history.json                      run history used by the dashboard
```

Names are made file-safe: anything other than letters, digits, `.`, `_`, `-` becomes `_` (so project `My App` is stored as `My_App`, and screen `login` on device `Pixel 8` as `login-Pixel_8.png`).

## Using the command

The command is available as an execute method (`visual: check`) and as a REST endpoint
(`POST /session/:sessionId/visual-regression/check`). Both take:

| Arg | Required | |
|---|---|---|
| `screen` | yes | Screen name, e.g. `login` |
| `device` | yes | Device name, e.g. `iPhone 15`. The image is named `<screen>-<device>` |
| `tolerance` | no | % of differing pixels (0–100) allowed before the check fails. Default `0` |
| `project` | no | Overrides capability / setting |
| `threshold` | no | Overrides the setting for this check |

It returns:

```jsonc
{
  "id": "mxjc97l5-befd32",
  "project": "MyApp",
  "name": "login-Pixel_8",
  "screen": "login",
  "device": "Pixel_8",
  "status": "failed",          // "new" (baseline created) | "passed" | "failed"
  "passed": false,
  "diffPercent": 7.9575,
  "diffPixels": 27119,
  "totalPixels": 340800,
  "tolerance": 0.1,
  "sizeMismatch": false,
  "baselinePath": "/…/MyApp/baseline/login-Pixel_8.png",
  "actualPath": "/…/MyApp/actual/login-Pixel_8__mxjc97l5-befd32.png",
  "diffPath": "/…/MyApp/diff/login-Pixel_8__mxjc97l5-befd32.png",
  "dashboardUrl": "http://localhost:4723/visual-regression/#project=MyApp&check=mxjc97l5-befd32"
}
```

The first check of a screen on a device has no baseline, so its screenshot becomes the baseline (`status: "new"`).
The command does not throw on a mismatch; assert on `passed` (or `diffPercent`) in your test.
A screenshot whose size differs from the baseline always fails.

### WebdriverIO

```js
browser.addCommand('visualRegressionCheck', function (screen, device, tolerance) {
  return this.execute('visual: check', { screen, device, tolerance });
});

const result = await driver.visualRegressionCheck('login', 'Pixel 8', 0.5);
expect(result.passed).toBe(true);
```

### Java

```java
Map<String, Object> result = (Map<String, Object>) driver.executeScript(
    "visual: check", Map.of("screen", "login", "device", "Pixel 8", "tolerance", 0.5));
assertTrue((Boolean) result.get("passed"), "Visual diff: " + result.get("dashboardUrl"));
```

### Python

```python
result = driver.execute_script("visual: check", {"screen": "login", "device": "Pixel 8", "tolerance": 0.5})
assert result["passed"], result["dashboardUrl"]
```

## Dashboard

Open `http://<appium-host>:<port>/visual-regression/`.

- Pick a project at the top; projects are discovered from the folders under `basePath`.
- **Needs review** lists the latest run of each screen/device that failed and has not been accepted. **Failed** and **All** show the full history.
- Baseline on the left, actual on the right; **Diff** (or the `D` key) switches the right side to the diff image. Click an image to enlarge it; ↑/↓ move through the list.
- **Accept as new baseline** copies that run's actual screenshot over the baseline.

The dashboard has no authentication: anyone who can reach the Appium port can view screenshots and accept baselines.

## Development

```bash
npm install
npm test              # unit tests for comparison and storage
```

End-to-end against a running server with `@appium/fake-driver` installed:

```bash
appium --use-plugins=visual-regression
APPIUM_PORT=4723 node test/e2e.js
```
