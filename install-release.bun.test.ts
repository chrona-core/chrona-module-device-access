import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linuxHelper } from './build-helper';
import { installRelease } from './install-release';

const packagePath = 'node_modules/@chrona-org/tsnet-linux-x64/chrona-tsnet';
const helper = 'synthetic Device Access attachment';
const expected = createHash('sha256').update(helper).digest('hex');
const record = {
  schema: 1,
  source: ['module.json'],
  artifacts: [{ path: linuxHelper, sha256: expected, executable: true }],
  build: { commands: ['bun install-release.ts'], toolchain: 'test', target: 'linux-x64' },
};

async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'device-release-'));
  try {
    await Bun.write(join(root, 'chrona-material.json'), JSON.stringify(record));
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test.skipIf(process.platform === 'win32')('[DEVICE-005] verifies the npm helper and sets its executable mode', async () => {
  await fixture(async root => {
    await Bun.write(join(root, packagePath), helper);
    await installRelease(root, true);
    expect(await Bun.file(join(root, linuxHelper)).text()).toBe(helper);
    expect((await stat(join(root, linuxHelper))).mode & 0o777).toBe(0o755);
  });
});

test('[DEVICE-005] missing or corrupt npm helper fails closed on Linux x64', async () => {
  await fixture(async root => {
    await expect(installRelease(root, true)).rejects.toThrow('Missing required Linux helper');
    await Bun.write(join(root, packagePath), 'corrupt');
    await expect(installRelease(root, true)).rejects.toThrow('SHA-256 mismatch');
    expect(await Bun.file(join(root, linuxHelper)).exists()).toBe(false);
  });
});

test('[DEVICE-005] other platforms do not require the Linux package', async () => {
  await fixture(async root => {
    await installRelease(root, false);
    expect((await Bun.file(join(root, 'chrona-material.json')).json()).artifacts).toEqual([]);
  });
});
