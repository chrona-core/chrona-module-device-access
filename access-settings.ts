export const credentialName = 'device_access';
export type Mode = 'funnel' | 'serve' | 'cloudflare';
type Cloudflare = { origin: string; team: string; audience: string; port: string };
export type AccessSettings = { mode: Mode; cloudflare?: Cloudflare };

export function parseMode(value: string): Mode {
  if (value === 'funnel' || value === 'serve' || value === 'cloudflare') return value;
  throw new Error('Choose a supported Device Access mode.');
}

export function parseCloudflare({ origin, team, audience, port }: Record<string, string>): Cloudflare {
  if (!origin || !/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z][a-z0-9-]*$/.test(origin) ||
    !team || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !audience || !/^[a-f0-9]{64}$/.test(audience) ||
    !port || !/^\d{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
    throw new Error('Enter the Cloudflare hostname, team domain, application AUD and loopback port.');
  }
  return { origin, team, audience, port };
}

export function parseAccessSettings(value: Record<string, string>): AccessSettings {
  const mode = parseMode(value.mode ?? 'funnel');
  const hasCloudflare = ['origin', 'team', 'audience', 'port'].some(field => Object.hasOwn(value, field));
  return { mode, ...(hasCloudflare ? { cloudflare: parseCloudflare(value) } : {}) };
}
