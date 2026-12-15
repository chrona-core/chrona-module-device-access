import { useEffect, useId, useState } from 'react';
import {
  ActionOption, Alert, Badge, Button, Input, ItemRow, PageHeader, PageShell, SectionPanel,
  SettingRow, SettingsForm, Stack, StatusBanner, defineChronaPage, useConfirmation,
  useLocale, useModuleMutation, useModuleQuery, useToast,
} from '@chrona/web-ui';
import { credentialName, parseCloudflare, type Mode } from '../access-settings';
import type { createDeviceAccess } from '../tailscale';

type View = Awaited<ReturnType<ReturnType<typeof createDeviceAccess>['status']>> & { mode?: Mode; cloudflareConfigured?: boolean };
type Action = 'select' | 'login' | 'enable' | 'disable';

const methods = [
  ['serve', 'Tailscale Serve', '仅允许符合 Tailnet 访问策略的设备连接。', 'Only devices allowed by your tailnet policy can connect.'],
  ['funnel', 'Tailscale Funnel', '提供公开 HTTPS 链接，访客须输入 Chrona 密码。', 'Anyone can open the HTTPS link. Chrona requires your password.'],
  ['cloudflare', 'Cloudflare Tunnel + Access', '访客先通过 Cloudflare Access 验证，再进入 Chrona。', 'Visitors sign in to Cloudflare Access before reaching Chrona.'],
] as const;
const fields = [
  ['hostname', '公开主机名', 'Public hostname', 'chrona.example.com'],
  ['team', 'Access 团队域名', 'Access team domain', 'example.cloudflareaccess.com'],
  ['audience', 'Access 应用 AUD', 'Access application AUD', ''],
  ['port', '回环端口', 'Loopback port', '18786'],
] as const;

function statusText(view: View, mode: Mode, zh: boolean) {
  if (view.phase === 'ready' && mode === 'serve') {
    return zh ? 'Tailscale 已连接，可以为 Tailnet 内的设备开启访问。' : 'Tailscale is connected. You can enable access for devices on your tailnet.';
  }
  if (!zh) return view.message;
  switch (view.phase) {
    case 'checking': return '正在检查设备访问…';
    case 'install': {
      const host = /^Tailscale was not found on (.+), the server running Chrona\./.exec(view.message)?.[1];
      return `请在运行 Chrona 的服务器${host ? `（${host}）` : ''}上安装 Tailscale，然后重新检查。`;
    }
    case 'login': {
      const host = /^Connect (.+), the server running Chrona,/.exec(view.message)?.[1];
      return `请将运行 Chrona 的服务器${host ? `（${host}）` : ''}连接到你的 Tailscale 账号。`;
    }
    case 'ready': return mode === 'cloudflare' ? '设置 Cloudflare Tunnel 和 Access 应用后，即可在此开启访问。' : 'Tailscale 已连接，可以发布受 Chrona 密码保护的链接。';
    case 'starting': return view.message === 'Waiting for the HTTPS link to respond.' ? '正在等待 HTTPS 链接响应…'
      : view.message === 'Waiting for Tailscale.' ? '正在等待 Tailscale…' : '正在应用设备访问设置…';
    case 'authorize': return view.message === 'Approve Funnel in Tailscale to publish the link.'
      ? '请在 Tailscale 中批准 Funnel 以发布链接。' : '请登录 Tailscale 以连接 Chrona。';
    case 'published': return methods.find(([id]) => id === mode)?.[2] ?? view.message;
    case 'error': return view.message;
  }
}

export default defineChronaPage(function DeviceAccess() {
  const locale = useLocale();
  const zh = locale === 'zh-CN';
  const t = (cn: string, en: string) => zh ? cn : en;
  const confirm = useConfirmation();
  const toast = useToast();
  const fieldPrefix = useId();
  const [access, setAccess] = useState({ hostname: '', team: '', audience: '', port: '18786' });
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const status = useModuleQuery<View>('status');
  const { data: view, refetch } = status;
  const change = useModuleMutation('configure', { onSettled: () => refetch() });
  const mode = view?.mode ?? 'funnel';
  const phase = view?.phase;
  const link = view?.link;
  const active = view?.active;
  const retryLogin = view?.retryLogin;
  const busy = saving || change.isPending || status.isFetching || phase === 'starting';
  const updatingCloudflare = editing || !view?.cloudflareConfigured;
  const error = saveError || (change.error?.message ?? status.error?.message ?? (phase === 'error' ? view?.message : undefined));
  const canEnable = phase === 'ready' || phase === 'error' && !active && !retryLogin;
  const awaiting = phase === 'starting' || phase === 'authorize';

  useEffect(() => {
    if (!awaiting) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refetch({ cancelRefetch: false });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [awaiting, refetch]);

  function configure(action: Action) {
    setSaveError('');
    change.mutate({ action });
  }

  async function saveAccess(selected: Mode, action: 'select' | 'enable') {
    setSaveError('');
    setSaving(true);
    try {
      const value: Record<string, string> = { mode: selected };
      if (action === 'enable') {
        const { hostname, ...fields } = access;
        try { Object.assign(value, parseCloudflare({ ...fields, origin: `https://${hostname}` })); }
        catch {
          setSaveError(t('请输入有效的 Cloudflare 主机名、团队域名、AUD 和端口。', 'Enter a valid Cloudflare hostname, team domain, AUD, and port.'));
          return;
        }
      }
      const response = await fetch(`/api/web/secrets/${credentialName}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value }),
      });
      if (!response.ok) throw new Error('Credential save failed');
      if (action === 'enable') {
        setAccess({ hostname: '', team: '', audience: '', port: '18786' });
        setEditing(false);
      }
      configure(action);
    } catch {
      setSaveError(t('无法保存设备访问设置，请重试。', 'Could not save Device Access settings. Try again.'));
    } finally { setSaving(false); }
  }

  async function publish() {
    if (await confirm({
      title: t('发布公开访问链接？', 'Publish a public access link?'),
      message: t('任何人都可以打开此链接。访客仍须输入 Chrona 密码才能登录。', 'Anyone can open this link. Visitors still need the Chrona password to sign in.'),
      action: t('发布公开链接', 'Publish public link'), cancel: t('取消', 'Cancel'),
    })) configure('enable');
  }

  async function turnOff() {
    if (phase === 'published' && !await confirm({
      title: t('关闭设备访问？', 'Turn off device access?'),
      message: t('此访问链接将停止工作。', 'This access link will stop working.'),
      action: t('关闭访问', 'Turn off access'), cancel: t('取消', 'Cancel'), danger: true,
    })) return;
    configure('disable');
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      toast.add({ title: t('已复制链接', 'Link copied') });
    } catch (error) {
      console.error(JSON.stringify({ component: 'device-access', event: 'copy_failed', error: String(error) }));
      toast.add({ title: t('无法复制链接', 'Could not copy link'), description: t('请手动选择并复制地址。', 'Select and copy the address manually.') });
    }
  }

  const disableAccess = active && <Button type="button" variant="outline" size="sm" disabled={change.isPending}
    onClick={() => void turnOff()}>{phase === 'published' ? t('关闭访问', 'Turn off access') : t('取消访问', 'Cancel access')}</Button>;
  const statusAction = phase === 'install' ? <Button variant="outline" size="sm" nativeButton={false}
    render={<a role="link" href="https://tailscale.com/docs/install" target="_blank" rel="noopener noreferrer" />}>
    {t('安装 Tailscale', 'Install Tailscale')}
  </Button> : phase === 'login' ? <Button type="button" variant="primary" size="sm" disabled={busy}
    onClick={() => configure('login')}>{t('连接 Tailscale', 'Connect Tailscale')}</Button>
    : phase === 'authorize' && link ? <Stack row>
      <Button variant="primary" size="sm" nativeButton={false}
        render={<a role="link" href={link} target="_blank" rel="noopener noreferrer" />}>{t('在 Tailscale 中继续', 'Continue in Tailscale')}</Button>
      {disableAccess}
    </Stack> : disableAccess;

  return <PageShell width="narrow" lang={locale}>
    <PageHeader level={1} title={t('设备访问', 'Device Access')}
      badge={view && <Badge variant={phase === 'published' ? 'success' : 'neutral'}>{methods.find(([id]) => id === mode)?.[1]}</Badge>}
      description={t('选择从其他设备访问 Chrona 的方式。', 'Choose how to open Chrona on another device.')}
      actions={<Button type="button" variant="outline" size="sm" disabled={change.isPending || status.isFetching}
        loading={status.isFetching} onClick={() => void refetch()}>{t('重新检查', 'Check again')}</Button>} />
    {error && <Alert>{t('设备访问遇到问题。', 'There was a problem with device access.')} {error}</Alert>}
    {view && phase !== 'error' && <StatusBanner
      tone={phase === 'published' ? 'success' : phase === 'install' || phase === 'authorize' ? 'warning' : 'info'}
      title={statusText(view, mode, zh)} action={statusAction} />}
    {!view && !error && <StatusBanner tone="info" title={t('正在检查设备访问…', 'Checking device access…')} />}
    {phase === 'error' && (retryLogin || active) && <Stack row>
      {retryLogin && <Button type="button" variant="primary" size="sm" disabled={busy}
        onClick={() => configure('login')}>{t('重新连接 Tailscale', 'Reconnect Tailscale')}</Button>}
      {disableAccess}
    </Stack>}
    {phase === 'published' && link && <SectionPanel title={t('访问链接', 'Access link')} flush>
      <ItemRow title={<a className="ui-item-main" href={link} title={link} target="_blank" rel="noopener noreferrer">
        <span className="ui-item-title">{link}</span>
      </a>}
        primaryAction={<Button type="button" size="sm" variant="outline" onClick={() => void copy(link)}>{t('复制链接', 'Copy link')}</Button>} />
    </SectionPanel>}
    {view && <SectionPanel title={t('访问方式', 'Access method')} count={methods.length}
      description={active ? t('如需切换方式，请先关闭当前访问。', 'Turn off the current access method before switching.') : undefined}>
      <Stack>{methods.map(([id, label, cn, en]) => <ActionOption key={id}
        label={label} description={t(cn, en)} selected={mode === id} disabled={busy || active}
        onClick={() => { if (mode !== id) void saveAccess(id, 'select'); }} />)}</Stack>
    </SectionPanel>}
    {canEnable && (mode === 'cloudflare'
      ? <SectionPanel title={t('Cloudflare Access 配置', 'Cloudflare Access configuration')}
        description={updatingCloudflare ? t('为公开主机名启用 Cloudflare Access，并将命名 Tunnel 指向 Chrona 主机的回环端口。',
          'Require Cloudflare Access for the public hostname and point the named Tunnel to the loopback port on the Chrona host.') : undefined}>
        {updatingCloudflare ? <SettingsForm dirty={false} onSave={() => { if (!busy) void saveAccess('cloudflare', 'enable'); }}>
          {fields.map(([key, cn, en, placeholder]) => {
            const id = `${fieldPrefix}-${key}`;
            return <SettingRow key={key} label={t(cn, en)} htmlFor={id}>
              <Input id={id} type={key === 'port' ? 'number' : 'text'} required disabled={busy}
                min={key === 'port' ? 1024 : undefined} max={key === 'port' ? 65535 : undefined}
                placeholder={placeholder} value={access[key]}
                onChange={event => setAccess({ ...access, [key]: event.target.value })} />
            </SettingRow>;
          })}
          <div className="declarative-settings-footer">
            <Button type="submit" variant="primary" size="sm" disabled={busy} loading={change.isPending}>
              {t('开启 Cloudflare Access', 'Enable Cloudflare Access')}
            </Button>
          </div>
        </SettingsForm> : <Stack row>
          <Button type="button" variant="primary" size="sm" disabled={busy} onClick={() => configure('enable')}>
            {t('开启 Cloudflare Access', 'Enable Cloudflare Access')}
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setEditing(true)}>
            {t('更换设置', 'Replace settings')}
          </Button>
        </Stack>}
      </SectionPanel>
      : <SectionPanel title={t('开启访问', 'Enable access')}>
        <Stack row><Button type="button" variant="primary" size="sm" disabled={busy} loading={change.isPending}
          onClick={() => mode === 'funnel' ? void publish() : configure('enable')}>
          {mode === 'funnel' ? t('发布公开链接', 'Publish public link') : t('开启 Tailscale Serve', 'Enable Tailscale Serve')}
        </Button></Stack>
      </SectionPanel>)}
  </PageShell>;
});
