import { chrona, on, onDisconnect } from 'chrona';
import * as os from 'node:os';
import { join } from 'node:path';
import { requireSupervisedStop, spawnSupervised } from 'chrona/process';
import { createDeviceAccess } from './tailscale';

function tailscale() {
  return Bun.which('tailscale') ?? (process.platform === 'darwin' ? Bun.which('/Applications/Tailscale.app/Contents/MacOS/Tailscale') : null);
}

function executable() {
  const binary = tailscale();
  if (!binary) throw new Error('Install Tailscale on this host first');
  return binary;
}

const helper = process.platform === 'linux' && process.arch === 'x64'
  ? Bun.which(join(chrona.paths.module, 'dist', 'chrona-tsnet-linux-x64')) : null;
const state = join(chrona.paths.data, 'tsnet');
// Author's standalone SDK declarations only expose a subset of node:os.
const hostName = (os as typeof os & { hostname(): string }).hostname();
const nodeName = `chrona-${hostName.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 48).replace(/-+$/, '') || 'device'}`;

type Mode = 'funnel' | 'serve' | 'cloudflare';
let mode: Mode = 'funnel';
let access: { origin: string; team: string; audience: string; port: number } | undefined;

function accessSettings(args: Record<string, unknown>) {
  if (typeof args.hostname !== 'string' || typeof args.team !== 'string' || typeof args.audience !== 'string' ||
      typeof args.port !== 'number' || !Number.isInteger(args.port) || args.port < 1024 || args.port > 65535 ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/.test(args.hostname) ||
      !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(args.team) || !/^[a-f0-9]{64}$/.test(args.audience)) {
    throw new Error('Enter the Cloudflare hostname, team domain, application AUD and loopback port.');
  }
  return { origin: `https://${args.hostname}`, team: args.team, audience: args.audience, port: args.port };
}

const device = createDeviceAccess({
  mode: () => mode,
  cloudflare: () => Boolean(helper),
  cloudflareOrigin() {
    if (!access) throw new Error('Enter the Cloudflare Access settings first');
    return access.origin;
  },
  hostName,
  embedded: Boolean(helper),
  installed: () => Boolean(helper || tailscale()),
  async command(args) {
    if (helper) {
      if (args[0] === 'serve') return {};
      const file = Bun.file(join(state, 'dns-name'));
      const name = await file.exists() ? await file.text() : undefined;
      return name ? { BackendState: 'Running', Self: { DNSName: name } } : {};
    }
    const child = Bun.spawn([executable(), ...args], { timeout: 4000, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
    const [text, code] = await Promise.all([child.stdout.text(), child.exited]);
    if (code) throw new Error('Unable to check Tailscale. Open Tailscale on the host and make sure it is running.');
    return JSON.parse(text);
  },
  start(args, onOutput) {
    const helperArgs = ['-state', state, '-hostname', nodeName];
    if (helper && (args[0] === 'funnel' || args[0] === 'serve')) {
      helperArgs.push('-origin', args[3]!, '-target', args[2]!);
      if (args[0] === 'serve') helperArgs.push('-serve');
    } else if (helper && args[0] === 'cloudflare' && access) {
      helperArgs.push('-origin', args[1]!, '-target', args[2]!, '-access-team', access.team,
        '-access-audience', access.audience, '-access-port', String(access.port));
    }
    const child = helper ? spawnSupervised(helper, helperArgs) : spawnSupervised(executable(), args);
    child.process.stdout.setEncoding('utf8').on('data', onOutput);
    child.process.stderr.setEncoding('utf8').on('data', onOutput);
    const exited = Promise.all([child.ready, child.exited]).then(([, result]) => {
      requireSupervisedStop(result);
    });
    return { exited, stop: child.stop };
  },
  async web(origin) {
    const moduleId = chrona.dependencies.web;
    if (!moduleId) throw new Error('Activate Web before using Device Access');
    const reply = await chrona.call({ moduleId, tool: 'remote-entry' }, { origin, ...(mode === 'cloudflare' ? { cloudflare: true } : {}) }) as { port: number | null };
    return reply.port;
  },
  async probe(origin) {
    try {
      const request: RequestInit & { proxy: string } = { redirect: 'manual', signal: AbortSignal.timeout(4000), proxy: '' };
      const response = await fetch(`${origin}/api/web/auth/status`, request);
      if (mode === 'cloudflare') {
        const location = response.headers.get('location');
        const login = location && new URL(location, origin);
        return Boolean(response.status === 302 && login && login.origin === `https://${access?.team}` &&
          login.pathname.startsWith('/cdn-cgi/access/login/'));
      }
      return response.ok && (await response.json()).passwordSet === true;
    } catch (error) {
      // An HTTPS link can take time to appear after approval. The next check uses the same link.
      if (process.env.CHRONA_DEVICE_ACCESS_DEBUG) console.error(String(error));
      return false;
    }
  },
});

on('activated', async () => {
  const moduleId = chrona.dependencies.web;
  if (!moduleId) throw new Error('Device Access requires the Web application');
  await chrona.call({ moduleId, tool: 'page-set' }, {
    id: 'main', title: 'Device Access', description: 'Connect a device and manage which capabilities it can access.',
    localizations: { 'zh-CN': { title: '设备访问', description: '连接设备并管理可访问的功能。' } },
    layout: 'document', tools: ['status', 'configure'],
    javascript: await Bun.file(join(chrona.paths.module, 'dist', 'page.js')).text(),
  });
  return {};
});

onDisconnect(device.disconnect);

let queued = false;
const applying = { phase: 'starting', message: 'Applying the requested Device Access change.' };
on('tool', async event => {
  if (event.id === 'configure') {
    const action = event.args.action;
    if (action !== 'select' && action !== 'login' && action !== 'enable' && action !== 'disable') throw new Error('Unknown Device Access action');
    if (!queued) {
      const selected = event.args.mode ?? mode;
      if (selected !== 'funnel' && selected !== 'serve' && selected !== 'cloudflare') throw new Error('Unknown access mode');
      if (action !== 'disable' && selected !== mode) {
        device.resetMode();
        mode = selected;
      }
      if (action === 'select') return { result: { ...applying, mode } };
      if (action === 'enable' && mode === 'cloudflare') {
        device.resetMode();
        access = accessSettings(event.args);
      }
      queued = true;
      // The browser call entered through Web. Allow it to return before calling Web as this module.
      setTimeout(() => {
        void device.change(action).catch(error => {
          console.error(JSON.stringify({ component: 'device-access', event: 'configure_failed', error: String(error) }));
        }).finally(() => { queued = false; });
      }, 0);
    }
    return { result: { ...applying, mode } };
  } else if (event.id !== 'status') throw new Error('Unknown Device Access tool');
  return { result: { ...(queued ? applying : await device.status()), mode } };
});
