module.exports = {
  roots: ['<rootDir>/src'],
  collectCoverageFrom: [
    'src/**/*.js',
    'src/controllers/**/*.js',
    'src/routes/**/*.js',
    'src/utilities/**/*.js',
    'src/helpers/**/*.js',
    'src/models/**/*.js',
    'src/services/**/*.js',
    'src/middleware/**/*.js',
    // Exclude test files and mock data
    '!src/**/*.test.js',
    '!src/**/*.spec.js',
    '!src/**/*MockData.js',
    '!src/**/*MockData.jsx',
    '!src/test/**',
    '!src/__tests__/**',
    // Exclude WebSocket files (difficult to test)
    '!src/websockets/index.js',
    '!src/websockets/webSocketRouter.js',
    '!src/websockets/lbMessaging/**',
    '!src/websockets/TimerService/connectionsHandler.js',
  ],
  // Coverage floor, set a little below the real numbers (Nov 30, 2026: statements 55.6%,
  // branches 46%, functions 51.1%, lines 56%) so coverage cannot quietly drop.
  // Raise these as coverage goes up; never lower them to make a PR pass.
  coverageThreshold: {
    global: {
      branches: 45,
      functions: 50,
      lines: 55,
      statements: 55,
    },
  },

  // Coverage reporters - shows in terminal and generates reports
  coverageReporters: [
    'text', // Terminal output
    'text-summary', // Brief summary
    'lcov', // For CI/CD tools
    'html', // HTML report in coverage/ folder
    'json', // JSON report for parsing
    'json-summary', // Per-file totals, read by scripts/test-coverage-report.js
  ],
  testTimeout: 60000, // 1 minute for CI environments
  coverageDirectory: 'coverage',
  testEnvironment: 'node',
  transformIgnorePatterns: ['^.+\\.js$'],
  transform: {
    '^.+\\.js$': 'babel-jest',
  },
  moduleNameMapper: {
    '^puppeteer$': '<rootDir>/src/test/mocks/puppeteer.js',
  },
  setupFilesAfterEnv: ['<rootDir>/src/test/setup.js'],
  // Simple CI settings
  maxWorkers: 1, // Run tests sequentially
  forceExit: true, // Force exit after tests complete
};
