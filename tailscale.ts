// Adapted from 9Router's Tailscale status, login and Funnel workflow (MIT).
// See LICENSE-9ROUTER and README.md for attribution.
const funnelPorts = [443, 8443, 10000];
const cloudflareFailure = 'Cloudflare Access could not start. Check the saved settings and the local connector.';

export function findAuthorizationLink(output: string) {
  return output.match(/https:\/\/login\.tailscale\.com\/[a-zA-Z0-9/?=&_%.-]+/)?.[0];
}

export function funnelOrigin(dnsName: string, port: number) {
  const host = dnsName.toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host) || !funnelPorts.includes(port)) {
    throw new Error('Tailscale did not provide a supported HTTPS hostname');
  }
  return `https://${host}${port === 443 ? '' : `:${port}`}`;
}

export function availableFunnelPort(config: unknown) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid Tailscale Serve status');
  const { TCP, Foreground, Web, AllowFunnel } = config as Record<string, Record<string, unknown> | undefined>;
  const nested = Object.values(Foreground ?? {}) as { TCP?: Record<string, unknown> }[];
  const occupied = new Set([
    ...Object.keys(TCP ?? {}).map(Number),
    ...[...Object.keys(Web ?? {}), ...Object.keys(AllowFunnel ?? {})].map(key => Number(key.split(':').at(-1))),
    ...nested.flatMap(value => Object.keys(value.TCP ?? {}).map(Number)),
  ]);
  const port = funnelPorts.find(candidate => !occupied.has(candidate));
  if (!port) throw new Error('Tailscale ports 443, 8443 and 10000 are already in use');
  return port;
}

type View = {
  phase: 'checking' | 'install' | 'login' | 'ready' | 'starting' | 'authorize' | 'published' | 'error';
  message: string;
  link?: string;
  active?: boolean;
  retryLogin?: boolean;
};

type Task = { stop(): void; exited: Promise<void> };
export type TailscaleHost = {
  hostName: string;
  embedded?: boolean;
  mode?(): 'funnel' | 'serve' | 'cloudflare';
  cloudflareOrigin?(): string;
  cloudflare?(): boolean;
  command(args: string[]): Promise<unknown>;
  start(args: string[], onOutput: (text: string) => void): Task;
  web(origin: string | null): Promise<number | null>;
  probe(origin: string): Promise<boolean>;
  installed(): boolean;
};

export function createDeviceAccess(host: TailscaleHost) {
  let task: Task | undefined;
  let origin: string | undefined;
  let link: string | undefined;
  let failure: string | undefined;
  let busy = false;
  let loginTask = false;
  let webOpen = false;
  let listenerReady = false;
  const mode = () => host.mode?.() ?? 'funnel';

  async function identity() {
    const status = await host.command(['status', '--json']) as { BackendState?: string; AuthURL?: string; Self?: { DNSName?: string } };
    if (loginTask && status.AuthURL) link = findAuthorizationLink(status.AuthURL) ?? link;
    if (status.BackendState !== 'Running') return undefined;
    if (!status.Self?.DNSName) throw new Error('Tailscale is connected, but its DNS name is unavailable');
    return status.Self.DNSName;
  }

  async function cleanup() {
    if (webOpen) {
      await host.web(null);
      webOpen = false;
    }
  }

  function watch(args: string[], login: boolean) {
    let output = '';
    link = undefined;
    failure = undefined;
    loginTask = login;
    listenerReady = false;
    const cloudflare = args[0] === 'cloudflare';
    const pending = host.start(args, chunk => {
      output = (output + chunk).slice(-8192);
      listenerReady ||= /^DEVICE_ACCESS_READY$/m.test(output);
      if (!cloudflare) link = findAuthorizationLink(output) ?? link;
    });
    task = pending;
    void pending.exited.catch(error => {
      console.error(JSON.stringify({ component: 'device-access', event: 'access_process_failed', error: cloudflare ? cloudflareFailure : String(error) }));
    }).then(async () => {
      if (task !== pending) return;
      try {
        await cleanup();
        if (!login || /^DEVICE_ACCESS_ERROR:/m.test(output) || !await identity()) {
          const helperError = host.embedded && output.match(/^DEVICE_ACCESS_ERROR: ([^\r\n]+)/m)?.[1];
          failure = cloudflare ? cloudflareFailure : helperError || (/permission|access denied|operator|administrator|sudo/i.test(output)
            ? 'The Chrona account cannot configure Tailscale. Set up Tailscale for this account on the host, then try again.'
            : 'Tailscale stopped the operation. Check that Tailscale is running and your account can enable Funnel.');
        }
      } catch (error) {
        failure = cloudflare ? cloudflareFailure : error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ component: 'device-access', event: 'cleanup_failed', error: failure }));
      } finally {
        if (task === pending) {
          task = undefined;
          origin = undefined;
          link = undefined;
        }
      }
    });
  }

  async function status(): Promise<View> {
    if (mode() === 'cloudflare' && !host.cloudflare?.()) return { phase: 'error', message: 'Cloudflare Access requires the bundled Linux x86-64 helper.' };
    if (mode() !== 'cloudflare' && !host.installed()) return { phase: 'install', message: `Tailscale was not found on ${host.hostName}, the server running Chrona. Install it there, then check again.` };
    if (failure) return { phase: 'error', message: failure, active: Boolean(task || webOpen), retryLogin: loginTask };
    if (task && loginTask && !link) await identity();
    const currentOrigin = origin;
    const reachable = task && currentOrigin && (mode() === 'serve' && host.embedded ? listenerReady
      : (mode() !== 'cloudflare' || listenerReady) && await host.probe(currentOrigin));
    if (reachable && task && origin === currentOrigin) {
      const message = mode() === 'serve' ? 'Only devices allowed by your tailnet policy can connect.'
        : mode() === 'cloudflare' ? 'Visitors must sign in to Cloudflare Access before reaching Chrona.'
        : 'Anyone can open this link. Chrona requires your password.';
      return { phase: 'published', message, link: currentOrigin, active: true };
    }
    if (task && link) return { phase: 'authorize', message: loginTask || host.embedded ? 'Sign in to Tailscale to connect Chrona.' : 'Approve Funnel in Tailscale to publish the link.', link, active: true };
    if (task && origin) return { phase: 'starting', message: 'Waiting for the HTTPS link to respond.', active: true };
    if (task || busy) return { phase: 'starting', message: 'Waiting for Tailscale.', active: Boolean(task) };
    if (mode() === 'cloudflare') return { phase: 'ready', message: 'Configure your Cloudflare Tunnel and Access application, then enable the link here.' };
    return await identity() ? { phase: 'ready', message: 'Tailscale is connected. You can publish a password-protected link.' }
      : { phase: 'login', message: `Connect ${host.hostName}, the server running Chrona, to your Tailscale account.` };
  }

  async function change(action: 'login' | 'enable' | 'disable') {
    if (busy) return;
    busy = true;
    try {
      failure = undefined;
      if (action === 'disable') {
        const previous = task;
        task = undefined;
        origin = undefined;
        link = undefined;
        previous?.stop();
        await cleanup();
        await previous?.exited;
        return;
      }
      if (task) return;
      if (mode() === 'cloudflare') {
        if (action !== 'enable' || !host.cloudflare?.()) return;
        loginTask = false;
        const publicOrigin = host.cloudflareOrigin!();
        await cleanup();
        const localPort = await host.web(publicOrigin);
        if (!localPort) throw new Error('Web did not open its loopback entry');
        webOpen = true;
        origin = publicOrigin;
        watch(['cloudflare', publicOrigin, `http://127.0.0.1:${localPort}`], false);
        return;
      }
      if (!host.installed()) return;
      loginTask = action === 'login';
      const dnsName = await identity();
      if (action === 'login') {
        if (!dnsName) watch(['login'], true);
        return;
      }
      if (!dnsName) return;
      await cleanup();
      const port = availableFunnelPort(await host.command(['serve', 'status', '--json']));
      const publicOrigin = funnelOrigin(dnsName, port);
      const localPort = await host.web(publicOrigin);
      if (!localPort) throw new Error('Web did not open its local HTTPS proxy target');
      webOpen = true;
      origin = publicOrigin;
      // Use a foreground session, whose rule is removed when this process disconnects.
      const args = [mode(), `--https=${port}`, `http://127.0.0.1:${localPort}`];
      if (host.embedded) args.push(publicOrigin);
      watch(args, false);
    } catch (error) {
      origin = undefined;
      failure = mode() === 'cloudflare' ? cloudflareFailure : error instanceof Error ? error.message : String(error);
      await cleanup();
    } finally { busy = false; }
  }
  return {
    status, change,
    hasConnection: () => !!task || busy || webOpen,
    resetMode() {
      if (task || busy || webOpen) throw new Error('Turn off the current connection before changing access mode');
      failure = undefined;
      loginTask = false;
    },
    disconnect: () => task?.stop(),
  };
}
