'use strict';

/**
 * Plugin settings. Set them in the Appium config file under
 * `server.plugin.visual-regression`, or on the command line as
 * `--plugin-visual-regression-<kebab-name>` (e.g. `--plugin-visual-regression-base-path`).
 */
module.exports = {
  $schema: 'http://json-schema.org/draft-07/schema',
  type: 'object',
  additionalProperties: false,
  title: 'Visual regression plugin config',
  properties: {
    basePath: {
      type: 'string',
      description:
        'Folder holding the screenshots. Each project gets <basePath>/<project>/{baseline,actual,diff}. ' +
        'Relative paths are resolved against the directory Appium was started from.',
      default: './visual-regression',
    },
    project: {
      type: 'string',
      description:
        'Default project name. Can be overridden per session with the `appium:visualProject` capability ' +
        'or per check with the `project` argument.',
      default: 'default',
    },
    threshold: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: 'Per-pixel colour sensitivity passed to pixelmatch (0 = exact, 1 = anything goes).',
      default: 0.1,
    },
    historyLimit: {
      type: 'integer',
      minimum: 1,
      description: 'History entries kept per project. Older entries and their actual/diff images are deleted.',
      default: 200,
    },
  },
};
