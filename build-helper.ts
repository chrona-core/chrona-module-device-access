import { chmod, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const linuxHelper = 'dist/chrona-tsnet-linux-x64';

export async function buildLinuxHelper(root: string) {
  const output = join(root, linuxHelper);
  const cwd = join(root, 'tsnet');
  const env = { ...process.env, CGO_ENABLED: '0', GOOS: 'linux', GOARCH: 'amd64', GOWORK: 'off' };
  const version = Bun.spawnSync(['go', 'version'], { cwd, env, stderr: 'inherit' });
  if (!version.success) throw new Error(`Cannot determine Go version (exit ${version.exitCode})`);
  await mkdir(dirname(output), { recursive: true });
  const build = Bun.spawn(['go', 'build', '-mod=readonly', '-trimpath', '-buildvcs=false', '-o', output, '.'], {
    cwd, env, stdout: 'inherit', stderr: 'inherit',
  });
  const code = await build.exited;
  if (code !== 0) throw new Error(`Cannot build Linux tsnet helper (exit ${code})`);
  await chmod(output, 0o755);
  return version.stdout.toString().trim();
}

if (import.meta.main) console.log(await buildLinuxHelper(import.meta.dir));
