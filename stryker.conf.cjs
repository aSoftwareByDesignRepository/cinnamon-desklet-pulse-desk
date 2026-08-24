/** @type {import('@stryker-mutator/core').PartialStrykerOptions} */
module.exports = {
  mutate: ["pulse-desk@alex/pd_core.js"],
  testRunner: "command",
  commandRunner: {
    command: "node --test test/unit/*.test.js test/integration/*.test.js test/e2e/*.test.js",
  },
  coverageAnalysis: "off",
  timeoutMS: 15000,
  reporters: ["clear-text", "progress", "html"],
  htmlReporter: { fileName: "reports/mutation/index.html" },
  thresholds: { high: 90, low: 80, break: 80 },
  concurrency: 4,
};
