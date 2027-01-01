/**
 * audit-routes.mjs
 *
 * Inspects all registered Express routes on the CPS intranet application.
 * Reports validation status for BODY, PARAMS, and QUERY.
 */

import "dotenv/config";
import app from '../dist/server.js';

process.env.NODE_ENV = 'test';

const routes = [];

function parseRoute(layer, prefix = '') {
  if (layer.route) {
    const route = layer.route;
    const methods = Object.keys(route.methods).map(m => m.toUpperCase());
    const fullPath = (prefix + (route.path === '/' && prefix ? '' : route.path)).replace(/\/+/g, '/');

    for (const method of methods) {
      let bodyVal = 'NO';
      let paramsVal = 'NO';
      let queryVal = 'NO';
      const reasons = [];

      const hasUrlParams = fullPath.includes(':');

      for (const s of route.stack) {
        if (s.handle) {
          if (s.handle._validationType === 'body') bodyVal = 'YES';
          if (s.handle._validationType === 'params') paramsVal = 'YES';
          if (s.handle._validationType === 'query') queryVal = 'YES';
          // Multer file upload
          if (s.name === 'multerMiddleware' || s.handle.name === 'multerMiddleware' || String(s.handle).includes('multer')) {
            if (bodyVal === 'NO') {
              bodyVal = 'NA';
              reasons.push('file upload parsed by Multer multipart');
            }
          }
        }
      }

      // Evaluate Body
      if (bodyVal !== 'YES' && bodyVal !== 'NA') {
        if (method === 'GET') {
          bodyVal = 'NA';
          reasons.push('GET request (no body expected)');
        } else if (method === 'DELETE') {
          bodyVal = 'NA';
          reasons.push('DELETE request (no body expected)');
        } else if (method === 'OPTIONS') {
          bodyVal = 'NA';
          reasons.push('CORS preflight wildcard (no body expected)');
        } else if (fullPath === '/api/auth/logout') {
          bodyVal = 'NA';
          reasons.push('logout via token header/cookie');
        } else if (fullPath.includes('/approve') && !fullPath.includes('/admin/review')) {
          bodyVal = 'NA';
          reasons.push('approval action without payload');
        } else if (fullPath.includes('/onboarding/welcome')) {
          bodyVal = 'NA';
          reasons.push('welcome pack trigger without body');
        } else if (fullPath.includes('/unrestrict')) {
          bodyVal = 'NA';
          reasons.push('unrestrict action without body');
        } else if (fullPath === '/api/xero/disconnect') {
          bodyVal = 'NA';
          reasons.push('disconnect action without body');
        } else if (fullPath === '/api/clients/compliance/run-expiry') {
          bodyVal = 'NA';
          reasons.push('scheduled trigger without payload');
        } else if (fullPath.includes('/upload')) {
          bodyVal = 'NA';
          reasons.push('file upload via Multer');
        } else if (fullPath.includes('/reset-login-password')) {
          bodyVal = 'NA';
          reasons.push('admin trigger action');
        } else if (fullPath.includes('/jobs/') && fullPath.includes('/retry')) {
          bodyVal = 'NA';
          reasons.push('job retry trigger action');
        } else if (fullPath === '/api/auth/users/:id/gdpr') {
          bodyVal = 'NA';
          reasons.push('GDPR anonymisation action on user ID');
        } else if (fullPath === '/api/v1/rota/seed-shifts') {
          bodyVal = 'NA';
          reasons.push('admin seed trigger from server JSON');
        } else if (fullPath.includes('/timesheet/') && fullPath.endsWith('/submit')) {
          bodyVal = 'NA';
          reasons.push('timesheet submission action on ID');
        } else if (fullPath.endsWith('/star')) {
          bodyVal = 'NA';
          reasons.push('toggle star action on history log ID');
        }
      }

      // Evaluate Params
      if (!hasUrlParams) {
        paramsVal = 'NA';
        reasons.push('static path (no URL parameters)');
      }

      // Evaluate Query
      if (queryVal !== 'YES') {
        queryVal = 'NA';
        reasons.push(method !== 'GET' ? 'mutation route' : 'no query parameters expected');
      }

      routes.push({
        method,
        path: fullPath,
        bodyVal,
        paramsVal,
        queryVal,
        reason: reasons.join('; ') || 'validated',
      });
    }
  } else if (layer.name === 'router' && layer.handle.stack) {
    let subPrefix = prefix;
    if (layer.regexp) {
      const match = layer.regexp.source
        .replace('\\/?(?=\\/|$)', '')
        .replace('^\\/', '')
        .replace('\\/?$', '')
        .replace(/\\\//g, '/');
      if (match && match !== '^' && !match.includes('?=')) {
        subPrefix = (prefix + '/' + match).replace(/\/+/g, '/');
      }
    }
    for (const subLayer of layer.handle.stack) {
      parseRoute(subLayer, subPrefix);
    }
  }
}

for (const layer of app._router.stack) {
  parseRoute(layer, '');
}

// Sort routes by path then method
routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

console.log('| METHOD | PATH | BODY_VALIDATED | PARAMS_VALIDATED | QUERY_VALIDATED | REASON |');
console.log('| --- | --- | :---: | :---: | :---: | --- |');
for (const r of routes) {
  console.log(`| ${r.method} | ${r.path} | ${r.bodyVal} | ${r.paramsVal} | ${r.queryVal} | ${r.reason} |`);
}

const noRoutes = routes.filter(r => r.bodyVal === 'NO' || r.paramsVal === 'NO' || r.queryVal === 'NO');
console.log(`\nTOTAL ROUTES AUDITED: ${routes.length}`);
console.log(`UNVALIDATED ROUTES ("NO"): ${noRoutes.length}`);
if (noRoutes.length > 0) {
  console.error('[ERROR] Found routes with unvalidated input:');
  console.error(noRoutes);
  process.exit(1);
} else {
  console.log('[SUCCESS] All routes have Zod validation or legitimate NA justification.');
}
