**Languages:** English | [فارسی](README.fa.md)

# SOLO Panel

A free, open-source VPN panel for [Railway](https://railway.com). It runs
[Xray-core](https://github.com/XTLS/Xray-core), creates your connections
automatically and gives you one subscription link. No VPS or manual config.

## Features

- VLESS and Trojan over WebSocket, XHTTP and HTTP Upgrade
- One subscription link for VPN apps, with a status page in the browser
- Time, data and speed limits
- Chain Config: send the connection through your own server
- Backup and restore of all panel data in one file
- Automatic health checks and recovery
- Mobile-friendly dashboard in English and Persian
- Built-in Telegram proxy (Web proxy, MTProto or SOCKS5) with usage, clients and logs

## Install

No coding is needed. Do the steps in order, using a web browser.

**Words you will see:** *GitHub* stores the program's files. *Railway* is the
company whose computers run it. Your *service* is your running copy, shown as a
box in your Railway project.

### Step 1: Create two accounts

Sign up at [github.com](https://github.com), then at
[railway.com](https://railway.com) (signing in with GitHub is easiest).

### Step 2: Copy the program to your GitHub

While signed in to GitHub, open this project's page, click **Fork** (top right),
then **Create fork**. A fork is your own copy.

### Step 3: Start it on Railway

1. In Railway, click **New Project**.
2. Choose **Deploy from GitHub repo**. If Railway asks for access to GitHub, allow it.
3. Select your fork, then click **Deploy Now**.

### Step 4: Add storage (do not skip)

This is a disk that keeps your data. Without it, every redeploy erases your
password, settings and connections.

1. Right-click an empty area of your project and choose to add a **Volume**
   (or press `Ctrl+K`, on Mac `⌘K`, and search for `volume`).
2. If asked which service to connect it to, pick yours.
3. For **Mount path**, type exactly `/data`
4. If Railway shows a **Deploy** button, click it. Wait until the deployment
   shows as successful.

### Step 5: Get your web address

Click your service → **Settings** → **Networking** → **Public Networking** →
**Generate Domain**. You get an address like `your-app.up.railway.app`.

If Railway asks which port the app uses, keep the port it suggests. If you have
to type one, use the port in the deploy log line
`SOLO Panel listening on http://0.0.0.0:<port>` (service → **Deployments** →
**View logs**). The panel listens on that port.

### Step 6: Log in and change the password

Type your address followed by `/login` into the browser, for example
`https://your-app.up.railway.app/login`. The first password is `admin` (there is
no username). Bookmark this page, because the home page has no link to it.

> ⚠️ Change the password on the dashboard **immediately**. Until you do, anyone
> who finds your address can log in.

### Step 7: Set up the Telegram proxy (only if you want it)

The web address from step 5 is enough for the **Web proxy** mode. The
**MTProto** and **SOCKS5** modes also need a *TCP Proxy*: a second address that
Railway creates for Telegram. Do step 5 first. If you already added a TCP Proxy
and **Generate Domain** is missing, delete the TCP Proxy, generate the domain,
then add the TCP Proxy again.

You can type any port in the TCP Proxy. The panel shares its own port with the
Telegram proxy and listens on the TCP Proxy port automatically after the redeploy.

1. In Railway, click your service → **Settings** → **Networking**.
2. Click **TCP Proxy**.
3. Type a port, for example `8443`, and confirm.
4. Railway shows a new address, like `name.proxy.rlwy.net:12345`. The number at
   the end is chosen by Railway and is normally not the port you typed.
5. If Railway shows a **Deploy** button, click it. Otherwise redeploy the
   service, and wait for success.
6. Open your panel → **Telegram Proxy**, choose **MTProto** or **SOCKS5** under
   **Protocol** and apply.
7. Add the link shown on that page to Telegram.

> If the web address shows error 502 after you add the TCP Proxy, open
> **Settings** → **Networking**, click your domain and make sure its port is the
> same as the port in the deploy log line
> `SOLO Panel listening on http://0.0.0.0:<port>`.

Done. Now continue with **Connect**.

## Connect

1. Copy the **Subscription URL** from the dashboard.
2. Add it as a subscription in your VPN app (v2rayNG, v2rayN, Hiddify, Happ,
   NekoBox, Streisand, …).
3. Update the subscription, pick a connection and connect. If one fails, try another.

Open the same URL in a browser to see status, time left and data left.

## Manage

Press **Apply Changes** at the bottom of the dashboard to save modes and limits.

- **Modes:** turn protocols, transports, ALPN values and fingerprints on or off.
  Applying a mode change disconnects everyone briefly. **Manual Edit** opens
  **Choose output items**, where you untick single connections to leave them
  out of the subscription (saved with **Confirm**, no restart).
- **Limits:** set an end date and a data allowance (empty means unlimited). The
  VPN stops when either is reached, after a short delay. **Reset usage** sets
  the used data back to 0. The two warning buttons add a warning entry to the
  server list when 10% of the data or fewer than 5 days are left.
- **Speed limit:** cap upload and download in KB/s (empty means unlimited). The
  caps are shared by all connections and apply at once.
- **Advanced options:** show or hide an information entry at the top of the
  server list (days left, data used, version), and change the name of each
  connection and of the subscription. The texts accept placeholders such as
  `{flag}`, `{protocol}` and `{version}`, listed next to each field. Empty
  fields use the default.
- **Chain Config:** paste the share link (`vless://`, `vmess://`, `trojan://` or
  `ss://`) of your own server. Connections then go through SOLO first and
  through your server after it. While one is enabled, the subscription is sent
  as JSON, so your VPN app must support that. It is saved at once.
- **Export and Import:** **Export** downloads all panel data as one file.
  **Import** restores the sections you tick from such a file, replacing their
  current data. The file contains secrets (admin password hash, Telegram secret
  and connection credentials), so keep it private. Login sessions are not
  included.
- **Regenerate UUID:** use it if your connections are leaked or blocked. Every
  connection and the subscription URL get new values, so the old links stop
  working. Add the new subscription URL in your apps afterwards.

## Telegram proxy

Open **Telegram Proxy** at the top of the dashboard and add the link to Telegram.
One mode runs at a time:

| Mode | Extra setup |
| ---- | ----------- |
| **Web proxy** (default) | None. Needs a Telegram app that supports web proxy links. |
| **MTProto**, **SOCKS5** | Railway **TCP Proxy**, any port (install step 7). |

The page also shows a QR code, the secret or SOCKS5 login (you can regenerate
them, which disconnects everyone), live usage, the clients that connect (by IP,
with country flags) and the server log.

VPN limits do not apply to the Telegram proxy.

## FAQ

**Is it free?** The panel is free. Railway has its own pricing.

**Do I need a domain?** No. Railway gives you an HTTPS address.

**Why did my password or links reset?** No Volume was attached (step 4).

**I forgot my password.** You have to wipe the storage and start over, which
also creates new connections.

**More settings?** See [.env.example](.env.example).

## License

[MIT](LICENSE)
