#!/usr/bin/env node
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const envsDir = path.resolve(__dirname, 'envs');
const envs = fs.readdirSync(envsDir).filter(f => fs.statSync(path.join(envsDir, f)).isDirectory());

console.log('=== CPS Terraform Validation ===');

// Check if terraform CLI is installed
try {
  execSync('terraform version', { stdio: 'pipe' });
} catch (err) {
  console.error('\n[ERROR] Terraform CLI is not installed on this system.');
  console.error('Please install Terraform (e.g. winget install HashiCorp.Terraform) to validate configs.');
  process.exit(1);
}

let hasError = false;

for (const env of envs) {
  const envPath = path.join(envsDir, env);
  console.log(`\nValidating environment: ${env}...`);
  try {
    console.log(`  [1/3] terraform fmt -check (${env})`);
    execSync('terraform fmt -check', { cwd: envPath, stdio: 'inherit' });

    console.log(`  [2/3] terraform init -backend=false (${env})`);
    execSync('terraform init -backend=false', { cwd: envPath, stdio: 'inherit' });

    console.log(`  [3/3] terraform validate (${env})`);
    execSync('terraform validate', { cwd: envPath, stdio: 'inherit' });

    console.log(`  => Environment ${env}: VALID`);
  } catch (e) {
    console.error(`  => Environment ${env}: FAILED`);
    hasError = true;
  }
}

if (hasError) {
  console.error('\nTerraform validation failed for one or more environments.');
  process.exit(1);
} else {
  console.log('\nAll Terraform environments validated successfully.');
}
