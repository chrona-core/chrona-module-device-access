import { createHash } from 'node:crypto';
import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { linuxHelper } from './build-helper';

const repository = 'https://github.com/chrona-core/chrona-module-device-access';
const assetName = 'chrona-tsnet-linux-x64';
const maxAssetBytes = 64 * 1024 * 1024;
type Artifact = { path: string; sha256: string; executable?: boolean };
type RequestAsset = (url: URL, init: RequestInit) => Promise<Response>;

function assetUrl(commit: string) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Device Access installation needs a pinned GitHub source commit');
  return new URL(`${repository}/releases/download/device-access-${commit}/${assetName}`);
}

export async function fetchLinuxHelper(commit: string, expected: string, request: RequestAsset = fetch) {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('Device Access release is missing the Linux helper SHA-256');
  const url = assetUrl(commit);
  const options: RequestInit = { redirect: 'manual', signal: AbortSignal.timeout(120_000) };
  const requestAsset = (url: URL) => request(url, options).catch((error: unknown) => {
    const kind = error instanceof Error ? error.name : 'unknown';
    throw new Error(`Could not download Device Access release attachment (${kind})`);
  });
  let response = await requestAsset(url);
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) throw new Error('Device Access release attachment redirect has no location');
    const destination = new URL(location, url);
    if (destination.origin !== 'https://release-assets.githubusercontent.com' || destination.username || destination.password) {
      throw new Error('Device Access release attachment redirected outside GitHub release storage');
    }
    response = await requestAsset(destination);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Device Access release attachment unavailable at ${commit} (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const sha = createHash('sha256');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxAssetBytes) throw new Error('Device Access release attachment exceeds the material size limit');
      sha.update(value);
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (sha.digest('hex') !== expected) throw new Error(`Device Access release attachment SHA-256 mismatch for ${commit}`);
  return Buffer.concat(chunks, total);
}

export async function installRelease(root: string, commit: string, linuxX64: boolean, request?: RequestAsset) {
  const descriptor = join(root, 'chrona-material.json');
  const record = await Bun.file(descriptor).json() as { artifacts: Artifact[] };
  const helper = record.artifacts.find(artifact => artifact.path === linuxHelper);
  if (linuxX64) {
    if (!helper?.executable) throw new Error('Device Access release is missing its executable Linux helper declaration');
    const bytes = await fetchLinuxHelper(commit, helper.sha256, request);
    const output = join(root, linuxHelper);
    await Bun.write(output, bytes);
    await chmod(output, 0o755);
  } else if (helper) {
    record.artifacts = record.artifacts.filter(artifact => artifact.path !== linuxHelper);
    await Bun.write(descriptor, `${JSON.stringify(record, null, 2)}\n`);
  }
}

if (import.meta.main) {
  const linuxX64 = process.platform === 'linux' && process.arch === 'x64';
  await installRelease(import.meta.dir, process.env.CHRONA_BUILD_SOURCE_COMMIT ?? '', linuxX64);
}
