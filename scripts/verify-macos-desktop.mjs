import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options: {
  app: {type: 'string'}, version: {type: 'string'}, tgz: {type: 'string'}, output: {type: 'string'},
}});
assert(process.platform === 'darwin' && process.arch === 'arm64', 'Requires a native Apple Silicon runner');
for (const field of ['app', 'version', 'tgz', 'output']) assert(values[field], 'Missing --' + field);
const root = path.resolve(import.meta.dirname, '..');
const contents = path.join(await fs.realpath(values.app), 'Contents');
const plist = field => execFileSync('/usr/bin/plutil', [
  '-extract', field, 'raw', '-o', '-', path.join(contents, 'Info.plist'),
], {encoding: 'utf8'}).trim();
assert.equal(plist('CFBundleIdentifier'), 'com.deepseek.dsh');
assert.equal(plist('CFBundleShortVersionString'), values.version);
const binary = plist('CFBundleExecutable');
assert.equal(path.basename(binary), binary);
const executable = path.join(contents, 'MacOS', binary);
execFileSync('/usr/bin/lipo', [executable, '-verify_arch', 'arm64']);
for (const component of ['app.asar', 'runtime/bin/node', 'runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs']) {
  assert((await fs.stat(path.join(contents, 'Resources', component))).isFile(), component);
}

const output = path.resolve(values.output);
const tgz = await fs.realpath(values.tgz);
const installOutput = path.join(output, 'install');
const uiOutput = path.join(output, 'ui');
const run = (entry, args) => execFileSync(process.execPath, [path.join(import.meta.dirname, entry), ...args], {stdio: 'inherit'});
const result = async dir => JSON.parse(await fs.readFile(path.join(dir, 'result.json'), 'utf8'));
run('verify-release-install.mjs', [
  '--exe', executable, '--tgz', tgz, '--mode', 'fresh', '--work-assistant', '--output', installOutput,
  '--home-parent', path.join(root, '.dsh-verify/stable-release/install-homes'),
]);
const install = await result(installOutput);
assert(install.passed && install.ownedProcessesClosed);
assert.equal(install.phases.find(phase => phase.name === 'fresh:preservation')?.hostVersion, values.version);
const home = install.homes.find(entry => entry.mode === 'fresh').home;
run('verify-release-ui.mjs', ['--exe', executable, '--tgz', tgz, '--home', home, '--output', uiOutput]);
const ui = await result(uiOutput);
assert(ui.passed && ui.ownedProcessesClosed && ui.verification.rendererLoaded && ui.verification.chatEditable);
assert.equal(ui.hostVersion, values.version);
