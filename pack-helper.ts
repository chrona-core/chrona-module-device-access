import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildLinuxHelper, linuxHelper } from './build-helper';
import manifest from './package.json';

const root = import.meta.dir;
const name = '@chrona-org/tsnet-linux-x64';
const version = manifest.optionalDependencies[name];
const output = join(root, 'dist/npm');
await buildLinuxHelper(root);
const bytes = await Bun.file(join(root, linuxHelper)).bytes();
const record = await Bun.file(join(root, 'chrona-material.json')).json();
const artifact = record.artifacts.find((file: { path: string }) => file.path === linuxHelper);
if (!artifact?.executable || artifact.sha256 !== new Bun.CryptoHasher('sha256').update(bytes).digest('hex')) {
  throw new Error('Build the Linux release and verify the changed helper before packing');
}
await mkdir(output, { recursive: true });
await copyFile(join(root, linuxHelper), join(output, 'chrona-tsnet'));
await copyFile(join(root, 'LICENSE'), join(output, 'LICENSE'));
const modules = await Bun.$`CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOWORK=off go list -mod=readonly -deps -f '{{if .Module}}{{if not .Module.Main}}{{.Module.Path}} {{.Module.Dir}}{{end}}{{end}}' .`.cwd(join(root, 'tsnet')).text();
const notices = [];
for (const line of [...new Set(modules.trim().split('\n'))].filter(Boolean).sort()) {
  const split = line.indexOf(' '), dir = line.slice(split + 1);
  const files = (await readdir(dir)).filter(file => /^(LICENSE|NOTICE)(\..*)?$/i.test(file)).sort();
  if (!files.length) throw new Error(`Missing license for ${line.slice(0, split)}`);
  notices.push(line.slice(0, split));
  for (const file of files) notices.push(await readFile(join(dir, file), 'utf8'));
}
await Bun.write(join(output, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n'));
await Bun.write(join(output, 'package.json'), JSON.stringify({ name, version, license: 'MIT',
  repository: { type: 'git', url: 'git+https://github.com/chrona-core/chrona-module-device-access.git' },
  description: 'Linux x64 tsnet helper for Chrona Device Access', os: ['linux'], cpu: ['x64'],
  files: ['chrona-tsnet', 'THIRD-PARTY-NOTICES.txt'], publishConfig: { access: 'public' },
}, null, 2) + '\n');
await Bun.$`${process.execPath} pm pack --ignore-scripts --destination ${join(root, 'dist')}`.cwd(output);
