import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildChronaPage } from '@chrona/web-ui/build-page';
import manifest from './module.json';

const root = import.meta.dir;
const args = process.argv.slice(2);
const nativeTarget = process.platform === 'linux' && process.arch === 'x64' ? 'linux-x64'
  : process.platform === 'win32' && process.arch === 'x64' ? 'windows-x64' : 'tailscale-cli';
const target = args.length === 0 ? nativeTarget : args[1];
if ((args.length !== 0 && (args.length !== 2 || args[0] !== '--target')) ||
    (target !== 'linux-x64' && target !== 'windows-x64' && target !== 'tailscale-cli')) {
  throw new Error('Usage: bun run build [--target linux-x64|windows-x64|tailscale-cli]');
}
if (target === 'linux-x64' && process.platform === 'win32') {
  throw new Error('Build linux-x64 on a host that can set POSIX file modes');
}

const source = [
  'LICENSE-9ROUTER', 'README.md', 'docs/behavior-spec.md', 'index.ts', 'module.json', 'package.json',
  'bun.lock', 'build.ts', 'build.bun.test.ts', 'src/App.tsx', 'tailscale.ts', 'device-access.bun.test.ts',
  'tsnet/main.go', 'tsnet/access.go', 'tsnet/access_test.go', 'tsnet/main_test.go', 'tsnet/go.mod', 'tsnet/go.sum',
];
const page = 'dist/page.js';
const helper = 'dist/chrona-tsnet-linux-x64';
const artifacts = [{ path: page, executable: false }];
let toolchain = `Bun ${Bun.version}`;

const { javascript } = await buildChronaPage({ entry: join(root, 'src', 'App.tsx'), module: manifest.name });
await mkdir(join(root, 'dist'), { recursive: true });
if (target === 'linux-x64') {
  const cwd = join(root, 'tsnet');
  const env = { ...process.env, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: 'amd64', GOWORK: 'off' };
  const version = Bun.spawnSync(['go', 'version'], { cwd, env, stderr: 'inherit' });
  if (!version.success) throw new Error(`Cannot determine Go version (exit ${version.exitCode})`);
  toolchain += `; ${version.stdout.toString().trim()}`;
  const build = Bun.spawn(['go', 'build', '-mod=readonly', '-trimpath', '-buildvcs=false', '-o', join(root, helper), '.'], {
    cwd, env, stdout: 'inherit', stderr: 'inherit',
  });
  const code = await build.exited;
  if (code !== 0) throw new Error(`Cannot build Linux tsnet helper (exit ${code})`);
  await chmod(join(root, helper), 0o755);
  artifacts.push({ path: helper, executable: true });
}
await Bun.write(join(root, page), javascript);
if (process.platform !== 'win32') await chmod(join(root, page), 0o644);
const record = {
  schema: 1, source,
  artifacts: await Promise.all(artifacts.map(async ({ path, executable }) => ({
    path, executable, sha256: createHash('sha256').update(await readFile(join(root, path))).digest('hex'),
  }))),
  build: { commands: [`bun run build --target ${target}`], toolchain, target },
};
await Bun.write(join(root, 'chrona-material.json'), JSON.stringify(record, null, 2) + '\n');
