#!/usr/bin/env node
// Kept to old syntax on purpose: it has to run on old Node versions to say they are too old.
const parts = process.versions.node.split('.').map(Number);
if (parts[0]! < 22 || (parts[0] === 22 && parts[1]! < 18)) {
  console.error('Justcontinue needs Node 22.18 or newer. This terminal is using Node ' + process.versions.node + '.');
  console.error('Install a newer version from https://nodejs.org, or run "nvm install 22" if you use nvm.');
  process.exit(1);
}
import('./cli.js');
