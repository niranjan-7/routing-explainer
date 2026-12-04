/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  // Use the expr sources directly so tests don't need a build step.
  moduleNameMapper: { '^@routing-explainer/expr$': '<rootDir>/../packages/expr/src/index.ts' },
};
