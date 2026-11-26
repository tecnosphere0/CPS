process.env.CAPTCHA_PROVIDER = "mock";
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
  setupFilesAfterEnv: ["<rootDir>/tests/jest.setup.ts"],
  testMatch: ["**/tests/**/*.test.ts"],
  testTimeout: 30000,
};
