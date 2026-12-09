import { expect, test } from 'bun:test';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startModule } from 'chrona/testing';
import { buildProcessHelper } from '../Chrona/packages/process/scripts/build-helper';
import { availableFunnelPort, createDeviceAccess, findAuthorizationLink, funnelOrigin } from './tailscale';

test('[DEVICE-001] names the Chrona server when Tailscale is missing', async () => {
  const device = createDeviceAccess({
    hostName: 'chino',
    installed: () => false,
    async command() { throw new Error('Unexpected command'); },
    start() { throw new Error('Unexpected launch'); },
    async web() { throw new Error('Unexpected Web change'); },
    async probe() { throw new Error('Unexpected probe'); },
  });
  expect(await device.status()).toMatchObject({ phase: 'install', message: expect.stringContaining('chino, the server running Chrona') });
});

test('[DEVICE-001] skips existing routes and accepts only Tailscale authorization links', () => {
  expect(availableFunnelPort({ TCP: { 443: {} }, Foreground: { other: { TCP: { 8443: {} } } } })).toBe(10000);
  expect(() => availableFunnelPort({ TCP: { 443: {}, 8443: {}, 10000: {} } })).toThrow('already in use');
  expect(funnelOrigin('host.example.ts.net.', 8443)).toBe('https://host.example.ts.net:8443');
  expect(() => funnelOrigin('host.example.ts.net.evil.example', 443)).toThrow();
  expect(findAuthorizationLink('Open https://login.tailscale.com.evil.example/f/setup')).toBeUndefined();
});

test('[DEVICE-002] authorizes and publishes one foreground Funnel then closes its Web entry', async () => {
  const exit = Promise.withResolvers<void>();
  const calls: unknown[] = [];
  let reply = (text: string) => { throw new Error(text); };
  let reachable = false;
  const device = createDeviceAccess({
    hostName: 'chino',
    installed: () => true,
    async command(args) {
      return args[0] === 'status' ? { BackendState: 'Running', Self: { DNSName: 'host.example.ts.net.' } } : {};
    },
    start(args, output) {
      calls.push(args);
      reply = output;
      return { exited: exit.promise, stop: () => { calls.push('stop'); exit.resolve(); } };
    },
    async web(origin) { calls.push(origin); return origin && 12345 || null; },
    async probe() { return reachable; },
  });
  expect((await device.status()).phase).toBe('ready');
  await device.change('enable');
  reply('Go to https://login.tailscale.com/f/1234\n');
  expect(await device.status()).toMatchObject({ phase: 'authorize', link: 'https://login.tailscale.com/f/1234' });
  reachable = true;
  expect(await device.status()).toMatchObject({ phase: 'published', link: 'https://host.example.ts.net' });
  await device.change('disable');
  expect(calls).toEqual(['https://host.example.ts.net', ['funnel', '--https=443', 'http://127.0.0.1:12345'], 'stop', null]);
  expect((await device.status()).phase).toBe('ready');
});

test('[DEVICE-002] bundled helper receives the exact Web origin and reports a Funnel failure', async () => {
  const exit = Promise.withResolvers<void>();
  let emit!: (text: string) => void;
  const calls: unknown[] = [];
  const device = createDeviceAccess({
    hostName: 'chino', embedded: true, installed: () => true,
    async command(args) {
      return args[0] === 'status' ? { BackendState: 'Running', Self: { DNSName: 'chrona-chino.example.ts.net.' } } : {};
    },
    start(args, output) {
      calls.push(args);
      emit = output;
      return { exited: exit.promise, stop: () => exit.resolve() };
    },
    async web(origin) { calls.push(origin); return origin ? 12345 : null; },
    async probe() { return false; },
  });
  await device.change('enable');
  expect(calls).toEqual([
    'https://chrona-chino.example.ts.net',
    ['funnel', '--https=443', 'http://127.0.0.1:12345', 'https://chrona-chino.example.ts.net'],
  ]);
  emit('DEVICE_ACCESS_ERROR: enabling Funnel: access denied\n');
  exit.resolve();
  await Bun.sleep(0);
  expect(await device.status()).toMatchObject({ phase: 'error', message: 'enabling Funnel: access denied', active: false });
  expect(calls.at(-1)).toBeNull();
});

test('[DEVICE-002] Serve uses the tailnet listener and Cloudflare waits for its local gate', async () => {
  for (const mode of ['serve', 'cloudflare'] as const) {
    const exit = Promise.withResolvers<void>();
    let emit!: (text: string) => void;
    let launched: string[] = [];
    const device = createDeviceAccess({
      mode: () => mode, embedded: true, cloudflare: () => true,
      cloudflareOrigin: () => 'https://chrona.example.com', hostName: 'chino', installed: () => true,
      async command(args) {
        if (mode === 'cloudflare') throw new Error('Cloudflare does not use Tailscale');
        return args[0] === 'status' ? { BackendState: 'Running', Self: { DNSName: 'chrona-chino.example.ts.net' } } : {};
      },
      start(args, output) {
        launched = args;
        emit = output;
        return { exited: exit.promise, stop: () => exit.resolve() };
      },
      async web(origin) { return origin ? 12345 : null; },
      async probe() { return mode === 'cloudflare'; },
    });
    await device.change('enable');
    expect(launched[0]).toBe(mode);
    expect((await device.status()).phase).toBe('starting');
    emit('DEVICE_ACCESS_READY\n');
    expect((await device.status()).phase).toBe('published');
    await device.change('disable');
    expect((await device.status()).phase).toBe('ready');
  }
});

test.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('[DEVICE-002] stops the foreground Tailscale CLI before reporting access off', async () => {
  const root = await mkdtemp(join(import.meta.dir, '.device-access-cli-'));
  const pidFile = join(root, 'pid');
  const prebuilt = join(import.meta.dir, `../Chrona/packages/process/bin/${process.platform}-${process.arch}/chrona-process-guardian`);
  const variables = {
    CHRONA_MODULE: root,
    CHRONA_DATA: root,
    CHRONA_PROCESS_HELPER: process.env.CHRONA_PROCESS_HELPER ?? prebuilt,
    PATH: root,
  };
  const previous = Object.fromEntries(Object.keys(variables).map(name => [name, process.env[name]]));
  let app: Awaited<ReturnType<typeof startModule>> | undefined;
  try {
    if (!await Bun.file(variables.CHRONA_PROCESS_HELPER).exists()) {
      variables.CHRONA_PROCESS_HELPER = buildProcessHelper(join(root, 'guardian'));
    }
    await copyFile(join(import.meta.dir, 'module.json'), join(root, 'module.json'));
    await writeFile(join(root, 'tailscale'), `#!${process.execPath}
import { writeFileSync } from 'node:fs';
if (process.argv[2] === 'status') console.log('{}');
else if (process.argv[2] === 'login') {
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  setInterval(() => {}, 1000);
} else process.exit(2);
`, { mode: 0o700 });
    Object.assign(process.env, variables);
    app = await startModule(join(import.meta.dir, 'index.ts'));
    const tool = async (id: string, args: Record<string, unknown> = {}) => {
      const now = new Date().toISOString();
      const reply = await app!.send({ trigger: { kind: 'tool', id, firedAt: now, args }, now, params: {} });
      if (reply.error) throw new Error(reply.error);
      return reply.result?.result;
    };
    expect(await tool('configure', { action: 'login' })).toMatchObject({ phase: 'starting' });
    const waitFor = async (ready: () => Promise<boolean>) => {
      const deadline = Date.now() + 3000;
      while (!await ready()) {
        if (Date.now() >= deadline) throw new Error('Device Access CLI fixture did not settle');
        await Bun.sleep(20);
      }
    };
    await waitFor(() => Bun.file(pidFile).exists());
    const pid = Number(await readFile(pidFile, 'utf8'));
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(await tool('configure', { action: 'disable' })).toMatchObject({ phase: 'starting' });
    await waitFor(async () => (await tool('status') as { phase: string }).phase === 'login');
    expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    try { await app?.stop(); }
    finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('[DEVICE-003] Web must accept the configured origin before launching Funnel', async () => {
  const device = createDeviceAccess({
    installed: () => true,
    async command(args) {
      return args[0] === 'status' ? { BackendState: 'Running', Self: { DNSName: 'host.example.ts.net.' } } : {};
    },
    hostName: 'chino',
    start() { throw new Error('Funnel must stay off'); },
    async web() { throw new Error('Set a Chrona Web password first'); },
    async probe() { return false; },
  });
  await device.change('enable');
  expect(await device.status()).toMatchObject({ phase: 'error', message: 'Set a Chrona Web password first', active: false });
});
