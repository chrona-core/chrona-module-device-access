import { chrona, ModelError, on, onDisconnect } from 'chrona';
import * as os from 'node:os';
import { join } from 'node:path';
import { requireSupervisedStop, spawnSupervised } from 'chrona/process';
import { credentialName, parseAccessSettings, type AccessSettings } from './access-settings';
import meta from './meta.json';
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

// A foreground connection uses the settings it was opened with until it stops.
let settings: AccessSettings = { mode: 'funnel' };

async function readSettings(): Promise<AccessSettings> {
  try {
    return parseAccessSettings((await chrona.secret({ name: credentialName })).value);
  } catch (error) {
    if (error instanceof ModelError && error.reason === 'unconfigured') return { mode: 'funnel' };
    console.error(JSON.stringify({ component: 'device-access', event: 'settings_read_failed' }));
    throw new ModelError('unavailable', 'Could not read the saved Device Access configuration. Check the configuration and try again.');
  }
}

const device = createDeviceAccess({
  mode: () => settings.mode,
  cloudflare: () => Boolean(helper),
  cloudflareOrigin() {
    if (!settings.cloudflare) throw new Error('Enter the Cloudflare Access settings first');
    return settings.cloudflare.origin;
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
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    if (code) throw new Error('Unable to check Tailscale. Open Tailscale on the host and make sure it is running.');
    return JSON.parse(text);
  },
  start(args, onOutput) {
    const helperArgs = ['-state', state, '-hostname', nodeName];
    if (helper && (args[0] === 'funnel' || args[0] === 'serve')) {
      helperArgs.push('-origin', args[3]!, '-target', args[2]!);
      if (args[0] === 'serve') helperArgs.push('-serve');
    } else if (helper && args[0] === 'cloudflare' && settings.cloudflare) {
      const { team, audience, port } = settings.cloudflare;
      helperArgs.push('-origin', args[1]!, '-target', args[2]!, '-access-team', team,
        '-access-audience', audience, '-access-port', port);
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
    const tool = settings.mode === 'cloudflare' ? 'cloudflare-entry' : 'remote-entry';
    const reply = await chrona.call({ moduleId, tool }, { origin }) as { port: number | null };
    return reply.port;
  },
  async probe(origin) {
    try {
      const request: RequestInit & { proxy: string } = { redirect: 'manual', signal: AbortSignal.timeout(4000), proxy: '' };
      const response = await fetch(`${origin}/api/web/auth/status`, request);
      if (settings.mode === 'cloudflare') {
        const location = response.headers.get('location');
        const login = location && new URL(location, origin);
        return Boolean(response.status === 302 && login && login.origin === `https://${settings.cloudflare?.team}` &&
          login.pathname.startsWith('/cdn-cgi/access/login/'));
      }
      return response.ok && (await response.json()).passwordSet === true;
    } catch (error) {
      // An HTTPS link can take time to appear after approval. The next check uses the same link.
      if (settings.mode !== 'cloudflare' && process.env.CHRONA_DEVICE_ACCESS_DEBUG) console.error(String(error));
      return false;
    }
  },
});

on('activated', async () => {
  const moduleId = chrona.dependencies.web;
  if (!moduleId) throw new Error('Device Access requires the Web application');
  await chrona.call({ moduleId, tool: 'page-set' }, {
    id: 'main', title: meta.title, description: meta.descriptionEn, ...('icon' in meta ? { icon: meta.icon } : {}),
    localizations: { 'zh-CN': { title: meta.titleZh, description: meta.description } },
    layout: 'document', tools: ['status', 'configure'],
    javascript: await Bun.file(join(chrona.paths.module, 'dist', 'page.js')).text(),
  });
  return {};
});

onDisconnect(device.disconnect);

let queued = false;
const applying = { phase: 'starting', message: 'Applying the requested Device Access change.' };
on('tool', async event => {
  const action = event.id === 'configure' ? event.args.action : undefined;
  if ((action === undefined && event.id !== 'status') ||
      (action !== undefined && action !== 'select' && action !== 'login' && action !== 'enable' && action !== 'disable')) {
    throw new Error('Unknown Device Access action');
  }
  if (!queued && !device.hasConnection() && action !== 'disable') {
    const saved = await readSettings();
    if (!queued && !device.hasConnection()) {
      if (settings.mode !== saved.mode || action === 'select') device.resetMode();
      settings = saved;
    }
  }
  const details = { mode: settings.mode, cloudflareConfigured: !!settings.cloudflare };
  if (!queued && action && action !== 'select') {
    if (action === 'enable' && settings.mode === 'cloudflare' && !settings.cloudflare) {
      throw new ModelError('invalid', 'Enter the Cloudflare Access settings first.');
    }
    queued = true;
    // The browser call entered through Web. Allow it to return before calling Web as this module.
    setTimeout(() => {
      void device.change(action).catch(() => {
        console.error(JSON.stringify({ component: 'device-access', event: 'configure_failed' }));
      }).finally(() => { queued = false; });
    }, 0);
  }
  if (queued || action === 'select') return { result: { ...applying, ...details } };
  const view = await device.status();
  if (settings.mode === 'cloudflare') delete view.link;
  return { result: { ...view, ...details } };
});
