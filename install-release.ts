import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { linuxHelper } from './build-helper';

type Artifact = { path: string; sha256: string; executable?: boolean };

export async function installRelease(root: string, linuxX64: boolean) {
  const descriptor = join(root, 'chrona-material.json');
  const record = await Bun.file(descriptor).json() as { artifacts: Artifact[] };
  const helper = record.artifacts.find(artifact => artifact.path === linuxHelper);
  if (linuxX64) {
    if (!helper?.executable) throw new Error('Device Access release is missing its executable Linux helper declaration');
    const file = Bun.file(join(root, 'node_modules/@chrona-org/tsnet-linux-x64/chrona-tsnet'));
    if (!await file.exists()) throw new Error('Missing required Linux helper @chrona-org/tsnet-linux-x64');
    if (file.size > 64 * 1024 * 1024) throw new Error('Device Access helper exceeds the material size limit');
    const bytes = await file.bytes();
    if (new Bun.CryptoHasher('sha256').update(bytes).digest('hex') !== helper.sha256) {
      throw new Error('Device Access npm helper SHA-256 mismatch');
    }
    const output = join(root, linuxHelper);
    await Bun.write(output, bytes);
    await chmod(output, 0o755);
  } else if (helper) {
    record.artifacts = record.artifacts.filter(artifact => artifact.path !== linuxHelper);
    await Bun.write(descriptor, `${JSON.stringify(record, null, 2)}\n`);
  }
}

if (import.meta.main) await installRelease(import.meta.dir, process.platform === 'linux' && process.arch === 'x64');
