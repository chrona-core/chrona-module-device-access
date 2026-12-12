# Chrona Device Access

Set a Chrona Web password, then open **Apps → Device Access** and select an access method. Use **Turn off access** before switching to another method. Device Access saves the selected method and Cloudflare fields in your Chrona credentials. Enable access again after restarting Device Access.

- **Tailscale Serve** offers an HTTPS link to devices permitted by the tailnet policy. It requires MagicDNS and HTTPS in the Tailscale admin console.
- **Tailscale Funnel** offers a public HTTPS link. Anyone can reach the Chrona sign-in page. Enable Funnel for the Chrona node in the tailnet policy and confirm publication in Device Access.
- **Cloudflare Tunnel + Access** allows selected identities to use an ordinary browser. Cloudflare Access authenticates visitors before the local connector forwards requests to Chrona, where they also sign in with the Chrona Web password.

On Linux x86-64, the bundled tsnet helper enrolls a separate `chrona-<host>` node. Select **Connect Tailscale** and complete its browser authorization. The device identity stays in the private module data directory. Other platforms use the host Tailscale CLI and its existing account for the two Tailscale modes.

## Cloudflare setup

Cloudflare Tunnel + Access uses the bundled Linux x86-64 helper. In Cloudflare Zero Trust, create a self-hosted Access application for the entire public hostname with an Allow policy for the intended users. Create a named Tunnel for that hostname and run its `cloudflared` connector on the Chrona host. Set its service to `http://127.0.0.1:18786` or another free loopback port. Preserve the public hostname in the forwarded HTTP Host header.

In Device Access, enter the public hostname, the Access team domain, the application's AUD, and the same loopback port. Select **Enable Cloudflare Access** and test with a browser signed into an allowed Cloudflare identity. To enter different values, select **Replace settings** after turning off access. Device Access checks for the Cloudflare login redirect. Its local listener validates each Access assertion's signature, issuer, audience and expiry before forwarding it to Web. Keep the named Tunnel's connector credentials in Cloudflare's connector configuration.

This module adapts the status, login and Funnel flow from [9Router](https://github.com/decolua/9router/tree/1f3117cd4102fa576654301a7d7f7b207361492b/src/lib/tunnel/tailscale); see `LICENSE-9ROUTER`.

## Build and package

Use the Web SDK supplied by Author or the selected Web release. `bun run build` selects the current host's target. The available targets are listed below.

- `bun run build --target linux-x64` builds the page and the executable tsnet helper with Go 1.26.3 or later. Build this target on a POSIX host.
- `bun run build --target windows-x64` builds the page. Windows uses the installed Tailscale CLI for Serve and Funnel.
- `bun run build --target tailscale-cli` builds the same page-only package for other CLI hosts.

Build the target before packaging or exporting a source checkout. Each build writes `chrona-material.json` with the selected source files, artifact SHA-256 digests and executable modes. Package exactly those files. An exported workspace can edit `tsnet/` or the page and run the build again.

For an official Git release, use Go 1.26.7 to run `bun run build --target linux-x64 --release`. Keep `dist/page.js` and the generated `chrona-material.json` with the source revision. Publish the tag `device-access-<full-source-commit>` for that exact commit. The release workflow rebuilds the Linux helper, checks its digest against the committed material, and uploads it as `chrona-tsnet-linux-x64` under that tag. Verify the attachment and digest before updating the Store catalog pin.

Chrona installs the pinned Git commit. On Linux x86-64 its supervised build runs `bun install-release.ts` to download, verify and enable the helper. Target machines need Bun and network access to the public release. Other platforms use the page and the host Tailscale CLI. Keep release tags and attachments available for approved versions whose local runtime needs restoration. The attachment is public, so the installer sends no credentials.

Run `bun run typecheck` with the Author SDK declarations in `.chrona/`. Run `bun test build.bun.test.ts install-release.bun.test.ts device-access.bun.test.ts` with the `chrona` test SDK and set `CHRONA_PROCESS_HELPER` to the absolute path of the platform’s native process guardian for the POSIX CLI test. Run `CGO_ENABLED=0 go test ./...` from `tsnet/` to check the helper.
