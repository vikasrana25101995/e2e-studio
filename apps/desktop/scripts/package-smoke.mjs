// Checks the packaged macOS app: layout, Playwright shipped unpacked, fuses set.
// Run after `npm run package`. The fuses stop Playwright from driving the packaged app, so the
// end-to-end check is the manual list in docs/release.md.
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listPackage } from '@electron/asar';
import { FuseV1Options, getCurrentFuseWire } from '@electron/fuses';

const release = fileURLToPath(new URL('../release/', import.meta.url));
const macDir = existsSync(release) && readdirSync(release).find((d) => d.startsWith('mac'));
if (!macDir) throw new Error(`No mac* build in ${release}; run npm run package first`);
const appPath = join(release, macDir, 'E2E Studio.app');
const resources = join(appPath, 'Contents', 'Resources');

let failed = false;
const check = (ok, label) => {
  console.log(`${ok ? 'ok' : 'FAIL'} - ${label}`);
  if (!ok) failed = true;
};

check(existsSync(join(resources, 'app.asar')), 'app.asar exists');
// @electron/asar comes in through electron-builder; listPackage paths start with the platform separator.
const inAsar = new Set(listPackage(join(resources, 'app.asar')).map((p) => p.replaceAll('\\', '/')));
for (const f of ['main.cjs', 'runner.cjs', 'install-browser.cjs']) check(inAsar.has(`/dist/${f}`), `dist/${f} is in app.asar`);
const unpacked = join(resources, 'app.asar.unpacked', 'node_modules');
check(existsSync(join(unpacked, 'playwright', 'cli.js')), 'playwright/cli.js is unpacked (record)');
check(existsSync(join(unpacked, 'playwright-core', 'package.json')), 'playwright-core is unpacked');
const req = createRequire(join(resources, 'app.asar.unpacked', 'x.js'));
check(Boolean(req.resolve('playwright')), 'playwright resolves from the unpacked app');

const fuses = await getCurrentFuseWire(join(appPath, 'Contents', 'MacOS', 'E2E Studio'));
// the wire holds char codes: 48 is "0" (disabled), 49 is "1" (enabled)
const off = (o) => fuses[o] === 48;
const on = (o) => fuses[o] === 49;
check(off(FuseV1Options.RunAsNode), 'fuse RunAsNode off');
check(off(FuseV1Options.EnableNodeOptionsEnvironmentVariable), 'fuse NODE_OPTIONS off');
check(off(FuseV1Options.EnableNodeCliInspectArguments), 'fuse --inspect off');
check(on(FuseV1Options.EnableEmbeddedAsarIntegrityValidation), 'fuse asar integrity on');
check(on(FuseV1Options.OnlyLoadAppFromAsar), 'fuse only-load-from-asar on');

if (failed) process.exit(1);
console.log('PACKAGE SMOKE OK');
