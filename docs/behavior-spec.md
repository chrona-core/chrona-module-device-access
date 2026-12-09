# Device Access behavior

| ID | Scenario | Expected behavior |
| --- | --- | --- |
| DEVICE-001 | An owner checks the host or starts configuration | Show the missing install or sign-in step. Only offer Tailscale's official authorization links. On Linux x86-64, enroll the bundled tsnet node and retain its identity in the module data directory. The CLI backend chooses a free Funnel port. |
| DEVICE-002 | A signed-in owner explicitly chooses to publish | Open a dedicated password-protected Web listener and launch one foreground Funnel. Report it live after the HTTPS check succeeds. Turning it off closes the listener and waits for the native guardian to confirm the foreground session's process group has stopped on macOS, or its descendants have stopped on Linux and Windows. Unknown stop evidence surfaces as a shutdown error. |
| DEVICE-003 | Chrona Web has no password | Refuse to expose the Web listener. |
| DEVICE-004 | A remote browser uses the Funnel link | Require a Web session, use secure cookies and validate the exact HTTPS origin. Keep password bootstrap, bearer authentication and other Chrona listeners outside the public entry. |
| DEVICE-005 | Device Access is built for installation | Record the SHA-256 of each selected artifact. Linux x86-64 includes the executable helper. Windows includes the page and uses the host Tailscale CLI for Serve and Funnel. |
