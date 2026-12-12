import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const root = import.meta.dir;

test('[DEVICE-005] Windows builds verifiable material for the Tailscale CLI host', async () => {
  const fixture = await mkdtemp(join(root, '.device-access-build-'));
  try {
    const { source } = await Bun.file(join(root, 'chrona-material.json')).json() as { source: string[] };
    for (const path of source) {
      const destination = join(fixture, path);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(root, path), destination);
    }
    const nativeWindowsX64 = process.platform === 'win32' && process.arch === 'x64';
    const args = nativeWindowsX64 ? [] : ['--target', 'windows-x64'];
    const build = Bun.spawnSync([process.execPath, join(fixture, 'build.ts'), ...args], { cwd: root, stderr: 'pipe' });
    expect({ code: build.exitCode, stderr: build.stderr.toString() }).toEqual({ code: 0, stderr: '' });

    const page = await readFile(join(fixture, 'dist', 'page.js'));
    const material = await Bun.file(join(fixture, 'chrona-material.json')).json();
    expect(material.build).toMatchObject({ target: 'windows-x64', commands: [] });
    expect(material.artifacts).toEqual([{
      path: 'dist/page.js', executable: false, sha256: createHash('sha256').update(page).digest('hex'),
    }]);
    expect((await stat(join(fixture, 'dist', 'page.js'))).mode & 0o111).toBe(0);
    expect(await Bun.file(join(fixture, 'dist', 'chrona-tsnet-linux-x64')).exists()).toBe(false);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
