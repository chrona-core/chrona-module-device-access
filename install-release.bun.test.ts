import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linuxHelper } from './build-helper';
import { fetchLinuxHelper, installRelease } from './install-release';

const commit = 'a'.repeat(40);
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

test.skipIf(process.platform === 'win32')('[DEVICE-005] installs the digest-checked attachment for the pinned commit and restores its executable mode', async () => {
  await fixture(async root => {
    const requests: string[] = [];
    await installRelease(root, commit, true, async (url, init) => {
      requests.push(url.href);
      expect(init.redirect).toBe('manual');
      return requests.length === 1
        ? Response.redirect('https://release-assets.githubusercontent.com/test')
        : new Response(helper);
    });
    expect(requests).toEqual([
      `https://github.com/chrona-core/chrona-module-device-access/releases/download/device-access-${commit}/chrona-tsnet-linux-x64`,
      'https://release-assets.githubusercontent.com/test',
    ]);
    expect(await Bun.file(join(root, linuxHelper)).text()).toBe(helper);
    expect((await stat(join(root, linuxHelper))).mode & 0o777).toBe(0o755);
  });
});

test('[DEVICE-005] a missing or different release attachment leaves no installed helper', async () => {
  await fixture(async root => {
    for (const [response, error] of [[new Response(null, { status: 404 }), 'HTTP 404'], [new Response('different bytes'), 'SHA-256 mismatch']] as const) {
      await expect(installRelease(root, commit, true, async () => response)).rejects.toThrow(error);
      expect(await Bun.file(join(root, linuxHelper)).exists()).toBe(false);
    }
    expect(await Bun.file(join(root, 'chrona-material.json')).json()).toEqual(record);
  });
});

test('[DEVICE-005] only a pinned commit and GitHub release storage can select the helper', async () => {
  await expect(fetchLinuxHelper('main', expected, async () => { throw new Error('unexpected fetch'); })).rejects.toThrow('pinned GitHub source commit');
  await expect(fetchLinuxHelper(commit, expected, async () => Response.redirect('https://example.invalid/helper'))).rejects.toThrow('outside GitHub');
});

test('[DEVICE-005] other targets install the same source without a Linux attachment request', async () => {
  await fixture(async root => {
    await installRelease(root, '', false, async () => { throw new Error('unexpected fetch'); });
    expect(await Bun.file(join(root, 'chrona-material.json')).json()).toEqual({ ...record, artifacts: [] });
    expect(await Bun.file(join(root, linuxHelper)).exists()).toBe(false);
  });
});
