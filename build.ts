import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildChronaPage } from '@chrona/web-ui/build-page';
import { buildLinuxHelper, linuxHelper } from './build-helper';
import manifest from './module.json';
import { installRelease } from './install-release';
import { optionalDependencies } from './package.json';

const root = import.meta.dir;
const args = process.argv.slice(2);
const releaseIndex = args.indexOf('--release');
const release = releaseIndex !== -1;
if (release) args.splice(releaseIndex, 1);
const nativeTarget = process.platform === 'linux' && process.arch === 'x64' ? 'linux-x64'
  : process.platform === 'win32' && process.arch === 'x64' ? 'windows-x64' : 'tailscale-cli';
const target = args.length === 0 ? nativeTarget : args[1];
if ((args.length !== 0 && (args.length !== 2 || args[0] !== '--target')) ||
    (target !== 'linux-x64' && target !== 'windows-x64' && target !== 'tailscale-cli') || (release && target !== 'linux-x64')) {
  throw new Error('Usage: bun run build [--target linux-x64|windows-x64|tailscale-cli] [--release (Linux x64 only)]');
}
if (target === 'linux-x64' && process.platform === 'win32') {
  throw new Error('Build linux-x64 on a host that can set POSIX file modes');
}

const source = [
  'CHANGELOG.md', 'LICENSE', 'LICENSE-9ROUTER', 'README.md', 'access-settings.ts', 'docs/behavior-spec.md', 'index.ts', 'meta.json', 'module.json', 'package.json',
  'bun.lock', 'build.ts', 'build-helper.ts', 'build.bun.test.ts', 'install-release.ts', 'install-release.bun.test.ts',
  'src/App.tsx', 'tailscale.ts', 'device-access.bun.test.ts',
  'tsnet/main.go', 'tsnet/access.go', 'tsnet/access_test.go', 'tsnet/main_test.go', 'tsnet/go.mod', 'tsnet/go.sum', 'tsconfig.json',
];
const page = 'dist/page.js';
const artifacts = [{ path: page, executable: false }];
let toolchain = `Bun ${Bun.version}`;

const { javascript } = await buildChronaPage({ entry: join(root, 'src', 'App.tsx'), module: manifest.name });
await mkdir(join(root, 'dist'), { recursive: true });
if (target === 'linux-x64') {
  if (release) {
    await installRelease(root, true);
    toolchain += `; @chrona-org/tsnet-linux-x64@${optionalDependencies['@chrona-org/tsnet-linux-x64']}`;
  } else toolchain += `; ${await buildLinuxHelper(root)}`;
  artifacts.push({ path: linuxHelper, executable: true });
}
await Bun.write(join(root, page), javascript);
if (process.platform !== 'win32') await chmod(join(root, page), 0o644);
const record = {
  schema: 1, source,
  artifacts: await Promise.all(artifacts.map(async ({ path, executable }) => ({
    path, executable, sha256: createHash('sha256').update(await readFile(join(root, path))).digest('hex'),
  }))),
  build: { commands: release ? ['bun install-release.ts'] : [], toolchain, target },
};
await Bun.write(join(root, 'chrona-material.json'), JSON.stringify(record, null, 2) + '\n');
