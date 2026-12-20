# Rag on a private network

All modes support editing. Pick one mode per server and use a dedicated
HTTPS origin for it. The web app uses Web Crypto and a service worker.
Plain HTTP on another machine’s IP does not provide a secure browser context.

| Mode | Calculation | Server storage |
| --- | --- | --- |
| Shared session | Stag worker online, browser when disconnected | Memory by default, optional [encrypted file and log](state.md) |
| Encrypted relay | Browser on each device | One encrypted portable snapshot, replaced atomically |
| Local | Browser | None |

## NetBird with Caddy

Use the IP of the server's NetBird interface from `netbird status`. Configure
NetBird policy to allow only intended peers to reach that server over TCP
8443. If the host firewall blocks this port, permit it on the NetBird interface
only. For example, on NixOS with interface `wt0` use
`networking.firewall.interfaces.wt0.allowedTCPPorts = [ 8443 ];`.
No public port forwarding is required.

In the Rag checkout after [enabling flakes](../README.md), build
the app and create a stable random access token **once**. Protect this file
and keep it separate from the workbook. Regenerating it invalidates old links
and saved connections.

```sh
nix build
mkdir -p "$HOME/.config/rag" "$HOME/.local/share/rag"
nix develop -c node --input-type=module <<'JS'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
writeFileSync(process.env.HOME + "/.config/rag/session", randomBytes(32).toString("hex"), {flag:"wx",mode:0o600});
JS
```

Set `RAG_PRIVATE_IP` in both terminals. Substitute your actual address for
the example. In the first terminal start the app. To use the encrypted relay,
set the extra variable in the next section **before** starting Node.

```sh
export RAG_PRIVATE_IP=100.64.0.10
export RAG_ORIGIN="https://$RAG_PRIVATE_IP:8443"
export RAG_SESSION_FILE="$HOME/.config/rag/session"
./result/bin/rag
```

Node continues listening only on 127.0.0.1 port 8080. The server accepts
the configured host and origin. In a second terminal in the checkout run

```sh
export RAG_PRIVATE_IP=100.64.0.10
nix shell nixpkgs#caddy -c caddy run --config deploy/Caddyfile
```

The [Caddyfile](../deploy/Caddyfile) binds only to the supplied IP, disables
HTTP redirects and uses Caddy's local certificate authority. If your network
already has a trusted HTTPS proxy, you can use it instead. Preserve Host,
Origin, Authorization, ETag and conditional headers and allow PUT and POST.

For the supplied Caddy setup, transfer **only the public root certificate**
from `${XDG_DATA_HOME:-$HOME/.local/share}/caddy/pki/authorities/local/root.crt`
to each device using a trusted channel. Verify it before trusting it.
On iOS install the profile under Settings → General → VPN & Device Management,
then enable it under General → About → Certificate Trust Settings. On macOS
import it into Keychain Access and set SSL trust. On Android use the system
CA certificate installer. Browser support for user-installed roots varies.
Never copy the private keys. A trusted CA can issue certificates for other
sites too. Only do this for a server you control and protect its data directory.

Connect to NetBird and open the **full private link printed by Node** on
each device. The bare origin opens the local app or a remembered copy.
Rag removes the link fragment after opening. Share the original privately.
The token grants write access, including the ability to replace encrypted data.
There are no individual accounts or per-device revocation. Stop each process
with Ctrl-C. The default session loses its workbook on restart even with
a stable token. Use persistent storage for real work.

## Direct shared access

On a trusted private network, set `RAG_DIRECT=1` to open the shared
workbook at the bare origin. **Anyone who can reach this server
can read and edit everything.** Restrict access to trusted peers. Use a
dedicated HTTPS origin. For [encrypted storage](state.md), also set
`RAG_FILE` and `RAG_KEY_FILE`. Clients need no key or passphrase. The
server computes in memory and persists edits before acknowledging them.
Without a file, stopping the server clears the workbook. Direct mode excludes
relay and LSP. Leave `RAG_DIRECT` unset for the usual private links.

## Encrypted relay

To keep calculation and the passphrase on the clients, set

```sh
export RAG_RELAY_FILE="$HOME/.local/share/rag/mobile.rag"
```

Start Node as above. Leave `RAG_FILE`, `RAG_KEY_FILE` and `RAG_IMPORT` unset.
Use a new path or seed it with a copy of an encrypted snapshot exported
through Files. Avoid paths managed by the normal server and its log.
Open the private link on your first device before sharing it. Choose a
strong unique passphrase and use it on every device. A new file starts
with the example workbook. There is no passphrase recovery.

This mode disables server calculation, shared plaintext sync and Stag LSP.
Every successful upload replaces the complete encrypted document, with a
conditional write against the last observed ciphertext version. This costs
more bandwidth than shared diffs. The server sees sizes, timings and clients.
Keep independent backups. The service cannot guarantee protection against
rollback, deletion, a compromised device or a server delivering modified
JavaScript. Trust the app distribution and use test data until security review.

## Phone and offline use

Tap to select, double tap or hold to edit. The bottom controls switch views
and edit the selected cell. Swipe horizontally in a grid, or page with the
arrows. Tap **? for help** for source, file search and Files. Source opens
full screen on small displays. Locked cells can be changed through source.

Use **Add to Home Screen** in Safari or **Install app** in Chrome. Open it
online first. Installed apps can have separate storage from the browser.
To connect from the installed app, choose **Files → Open private session link**
and paste the complete same-origin link. Use the app at the origin root.
After upgrades close all tabs and reopen online so the new worker activates.

Offline storage is optional. In Files enter and repeat a passphrase and tap
**Keep encrypted offline copy**. In relay mode use the workbook passphrase
or select the checkbox when opening the private link. One copy per browser
profile and origin is supported. It includes the session token, current
workbook and queued changes encrypted together in IndexedDB. The passphrase
is required again after reopening. Use **Forget device copy** to remove it.
Browser storage can be evicted. Export independent snapshots.

With no saved copy, disconnected edits survive only in the open tab.
Offline edits recalculate locally. Reconnect with the workbook open and
close any editor or dialog for sync to resume. The queue is limited to
1,024 changes and the device record must fit the 4 MiB envelope. If another
device advanced the workbook, Rag keeps the pending version and flags a
conflict. **Save a snapshot first** to keep your version, then choose
**Discard pending edits and reload server copy** in Files and reapply
changes manually. Automatic merging and background sync while closed
are not supported.
