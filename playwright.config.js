// test/linux.test.js runs in Node's own test runner, see package.json.
// All tests take about 8 minutes. If one hangs for good, the run still ends, and the list tells which one it was.
module.exports = {
  testDir: 'test', testMatch: '*.spec.js', timeout: 120_000, globalTimeout: 20 * 60_000, workers: 1, reporter: 'list',
};
