import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe("R4: Docker Compose Production Safety & Dev Override", () => {
  const composePath = path.resolve(__dirname, "../../deployment/docker/docker-compose.yml");
  const devOverridePath = path.resolve(__dirname, "../../deployment/docker/docker-compose.dev.yml");

  it("docker-compose.yml exists and has production-safe defaults", () => {
    expect(fs.existsSync(composePath)).toBe(true);
    const content = fs.readFileSync(composePath, "utf8");

    // NODE_ENV must not default to development (must default to production or be required)
    expect(content).not.toMatch(/NODE_ENV:\s*\$\{NODE_ENV:-development\}/);
    expect(content).toMatch(/NODE_ENV:\s*\$\{NODE_ENV:-production\}/);

    // CAPTCHA_PROVIDER must be required with clear error message (no empty default)
    expect(content).toMatch(/CAPTCHA_PROVIDER:\s*\$\{CAPTCHA_PROVIDER:\?CAPTCHA_PROVIDER is required/);

    // DISABLE_INTEGRATIONS must be explicitly required (no implicit real emails)
    expect(content).toMatch(/DISABLE_INTEGRATIONS:\s*\$\{DISABLE_INTEGRATIONS:\?DISABLE_INTEGRATIONS is required/);

    // TRUST_PROXY defaults to 1 for reverse proxy/ALB deployment
    expect(content).toMatch(/TRUST_PROXY:\s*\$\{TRUST_PROXY:-1\}/);

    // CSRF_SECRET and CRON_SECRET must be required
    expect(content).toMatch(/CSRF_SECRET:\s*\$\{CSRF_SECRET:\?CSRF_SECRET is required\}/);
    expect(content).toMatch(/CRON_SECRET:\s*\$\{CRON_SECRET:\?CRON_SECRET is required\}/);
  });

  it("docker-compose.dev.yml exists and provides explicit local dev overrides", () => {
    expect(fs.existsSync(devOverridePath)).toBe(true);
    const content = fs.readFileSync(devOverridePath, "utf8");

    expect(content).toMatch(/NODE_ENV:\s*development/);
    expect(content).toMatch(/CAPTCHA_PROVIDER:\s*mock/);
    expect(content).toMatch(/DISABLE_INTEGRATIONS:\s*["']?true["']?/);
    expect(content).toMatch(/TRUST_PROXY:\s*0/);
  });
});
