/**
 * backend/scripts/route-matrix.ts
 *
 * Inspects Express router stack and produces the Route-to-Role Authorization Matrix
 * written to docs/module-01/route-authorization-matrix.md.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import app from "../server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface DiscoveredRoute {
  method: string;
  path: string;
  isPublic: boolean;
  authRequired: boolean;
  allowedRoles: string[];
  permissionCheck?: string;
  clinicianScoped: boolean;
  cronProtected: boolean;
  middlewares: string[];
}

/**
 * #7 — Scheduled (cron) endpoints authenticate with the CRON_SECRET bearer inside the
 * handler (safeEqualSecret), not via verifyToken/allowRoles middleware. They must therefore
 * NOT be labelled "All Authenticated"; they are system routes protected by CRON_SECRET.
 */
function isCronProtected(routePath: string): boolean {
  return /\/cron\//.test(routePath);
}

const PUBLIC_ALLOWLIST = new Set([
  "GET /health",
  "GET /api/health",
  "GET /api/auth/lock-status",
  "GET /api/auth/captcha-config",
  "GET /api/auth/csrf-token",
  "POST /api/auth/login",
  "POST /api/auth/set-password",
  "GET /",
  "OPTIONS *",
]);

function isRoutePublic(method: string, routePath: string): boolean {
  if (PUBLIC_ALLOWLIST.has(`${method} ${routePath}`)) return true;
  if (routePath.startsWith("/api-docs")) return true;
  if (routePath === "/api/client/track" || routePath.startsWith("/api/clients/track")) return true;
  if (routePath === "/api/xero/callback") return true;
  return false;
}

function traverseStack(stack: any[], basePath = "", inheritedMiddlewares: any[] = []): DiscoveredRoute[] {
  const routes: DiscoveredRoute[] = [];

  for (const layer of stack) {
    if (layer.route) {
      const route = layer.route;
      const routePath = (basePath + (route.path === "/" ? "" : route.path)).replace(/\/+/g, "/") || "/";
      const methods = Object.keys(route.methods).map((m) => m.toUpperCase());

      const allLayerHandles = [
        ...inheritedMiddlewares,
        ...route.stack.map((s: any) => s.handle),
      ];

      const middlewareNames = allLayerHandles
        .map((h: any) => h.name || "anonymous")
        .filter((name: string) => name !== "anonymous");

      const hasAuthMiddleware = allLayerHandles.some((h: any) => {
        const name = h.name;
        return (
          name === "verifyToken" ||
          name === "authenticate" ||
          name === "auth" ||
          h.allowedRoles ||
          h.permission
        );
      });

      const allowedRolesSet = new Set<string>();
      let clinicianScoped = false;
      let permissionCheck: string | undefined;

      for (const h of allLayerHandles) {
        if (h.allowedRoles && Array.isArray(h.allowedRoles)) {
          for (const r of h.allowedRoles) allowedRolesSet.add(r);
        }
        if (h.clinicianScoped) {
          clinicianScoped = true;
        }
        if (h.permission) {
          permissionCheck = `${h.permission.action}:${h.permission.subject}`;
        }
      }

      for (const method of methods) {
        const isPublic = isRoutePublic(method, routePath);
        const roles = Array.from(allowedRolesSet);
        const cronProtected = isCronProtected(routePath);

        routes.push({
          method,
          path: routePath,
          isPublic,
          authRequired: !isPublic && (hasAuthMiddleware || cronProtected || routePath.startsWith("/api")),
          allowedRoles: isPublic
            ? ["Public"]
            : cronProtected
            ? ["CRON_SECRET (system)"]
            : roles.length > 0
            ? roles
            : routePath.startsWith("/api/v1/external/")
            ? ["Service account (no user)"]
            : ["All Authenticated"],
          permissionCheck,
          clinicianScoped,
          cronProtected,
          middlewares: middlewareNames,
        });
      }
    } else if (layer.name === "router" && layer.handle?.stack) {
      let prefix = "";
      if (layer.regexp) {
        const match = layer.regexp.source.match(/^\^\\?(.*?)\\\/?(?=\\\/|\$|\?)/);
        prefix = match ? match[1].replace(/\\\//g, "/") : "";
        if (prefix && !prefix.startsWith("/")) prefix = "/" + prefix;
      }

      // Check router-level middlewares
      const routerLevelHandles = layer.handle.stack
        .filter((s: any) => !s.route && typeof s.handle === "function")
        .map((s: any) => s.handle);

      const subRoutes = traverseStack(layer.handle.stack, basePath + prefix, [
        ...inheritedMiddlewares,
        ...routerLevelHandles,
      ]);
      routes.push(...subRoutes);
    }
  }

  return routes;
}

export function generateMatrix(): DiscoveredRoute[] {
  return traverseStack((app as any)._router.stack);
}

export function buildMarkdown(routes: DiscoveredRoute[]): string {
  // Sort routes by path, then method
  routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

  let md = `# Route-to-Role Authorization Matrix (AUTH 06)

This document is automatically generated by \`backend/scripts/route-matrix.ts\`.
It maps every route in the CPS CRM & Intranet API to its authorization requirements and allowed roles.

## Summary
- **Total Registered Routes**: ${routes.length}
- **Public Routes**: ${routes.filter((r) => r.isPublic).length}
- **Protected Routes**: ${routes.filter((r) => !r.isPublic).length}
- **Clinician-Scoped Routes (IDOR-Protected)**: ${routes.filter((r) => r.clinicianScoped).length}

## Canonical Roles
1. \`super_admin\`: Full platform access, user management, audit logs, system configurations.
2. \`director\`: High-level operations, management dashboards, reporting.
3. \`ops_manager\`: Operations, rota management, leave approvals, shifts.
4. \`finance\`: Financial reporting, invoicing, rate summaries, Xero synchronization.
5. \`compliance_training\`: Compliance documents, clinician training tracking, certificate verification.
6. \`workforce\`: Clinician management, workforce availability, staffing.
7. \`clinician\`: Self-service timesheet entry, clock-in/out, own rota, own compliance. Restricted from others' data.

---

## Route Matrix

| HTTP Method | Route Path | Access Level | Allowed Roles | Scoping / Protection |
| :--- | :--- | :--- | :--- | :--- |
`;

  for (const r of routes) {
    const access = r.isPublic ? "**Public**" : "Protected";
    const roles = r.isPublic ? "None (Public)" : r.allowedRoles.join(", ");
    let scoping = "Standard";
    if (r.cronProtected) scoping = "CRON_SECRET (system)";
    else if (r.clinicianScoped) scoping = "Clinician Self (IDOR Protected)";
    else if (r.permissionCheck) scoping = `CASL: \`${r.permissionCheck}\``;
    else if (r.allowedRoles.includes("super_admin") && r.allowedRoles.length === 1) scoping = "Super Admin Exclusive";

    md += `| \`${r.method}\` | \`${r.path}\` | ${access} | ${roles} | ${scoping} |\n`;
  }

  md += `\n---\n\n## Verification Rules Enforced\n1. **Default Deny**: Any route not explicitly in the public allowlist returns HTTP 401 when unauthenticated.\n2. **IDOR Scoping**: Clinician endpoints enforce that a clinician cannot view or manipulate records of other clinicians.\n3. **Administrative Segregation**: Sensitive operational actions (user management, audit logs, raw database testing) are strictly isolated to \`super_admin\`.\n`;

  return md;
}

export function run() {
  const routes = generateMatrix();
  const md = buildMarkdown(routes);
  const outPath = path.resolve(__dirname, "../../docs/module-01/route-authorization-matrix.md");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, md, "utf8");
  console.log(`[route-matrix] Successfully generated matrix with ${routes.length} routes to ${outPath}`);
}

const isMain = fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  run();
}
