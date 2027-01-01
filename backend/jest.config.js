process.env.CAPTCHA_PROVIDER = "mock";
// Tests never send mail: nothing listens here, whatever backend/.env says.
process.env.EMAIL_HOST = "127.0.0.1";
process.env.EMAIL_PORT = "1";
process.env.AUTH_RETURN_TOKEN_IN_BODY = "true";

export default {
  testEnvironment: "node",
  extensionsToTreatAsEsm: [".ts"],
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        useESM: true,
        isolatedModules: true,
      },
    ],
  },
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
  },
  testMatch: ["**/tests/**/*.test.ts"],
  // Clear auth_rate_limits once per test file (between files) for reliable isolation.
  setupFilesAfterEnv: ["<rootDir>/tests/jest.setup.ts"],
  testTimeout: 30000,
};
