/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  moduleNameMapper: { '^@routing-explainer/expr$': '<rootDir>/../packages/expr/src/index.ts' },
};
