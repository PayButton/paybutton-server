/** @type {import('ts-jest/dist/types').InitialOptionsTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  modulePaths: ['./'],
  setupFilesAfterEnv: ["./tests/setup.js"],
  // The integration test files share one database, and some of them empty whole
  // tables between tests, so test files must not run at the same time.
  maxWorkers: 1
};
