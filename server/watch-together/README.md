# Watch Together relay

A tiny WebSocket server that keeps everyone in a room in sync: play, pause, seek, what's playing, chat and reactions. **No video goes through it.** Each viewer streams from their own server, so a small VM (e.g. Oracle Cloud's free AMD micro) handles many rooms.

## Run locally

```sh
cd server/watch-together
npm install
npm start            # listens on :8787, WebSocket path /ws, health check /health
```

Desktop builds can use `ws://127.0.0.1:8787/ws` for testing. Android requires `wss://` (HTTPS), see below.

## Deploy on an Ubuntu VM (Oracle Cloud)

You need a domain or free subdomain pointing at the VM's public IP, e.g. `watch.example.com` (DuckDNS works).

1. Open port 443 (and 80, which Caddy uses for the certificate):
   - Oracle console → your instance → Subnet → Security List → add ingress rules for TCP 80 and 443 from `0.0.0.0/0`.
   - On the VM (Oracle images block ports by default):

     ```sh
     sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
     sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
     sudo netfilter-persistent save
     ```

2. Install Node.js 20 and Caddy:

   ```sh
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt-get install -y nodejs
   sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
   sudo apt-get update && sudo apt-get install -y caddy
   ```

3. Copy this folder to `/opt/watch-together` and install:

   ```sh
   sudo mkdir -p /opt/watch-together && sudo chown $USER /opt/watch-together
   # from your PC:  scp server/watch-together/{server.js,package.json} ubuntu@VM_IP:/opt/watch-together/
   cd /opt/watch-together && npm install --omit=dev
   ```

4. Run it as a service: `/etc/systemd/system/watch-together.service`

   ```ini
   [Unit]
   Description=Superstream Watch Together relay
   After=network.target

   [Service]
   WorkingDirectory=/opt/watch-together
   ExecStart=/usr/bin/node server.js
   Environment=PORT=8787
   Restart=always
   User=nobody
   NoNewPrivileges=true

   [Install]
   WantedBy=multi-user.target
   ```

   ```sh
   sudo systemctl daemon-reload && sudo systemctl enable --now watch-together
   ```

5. HTTPS with automatic certificates: `/etc/caddy/Caddyfile`

   ```
   watch.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

   ```sh
   sudo systemctl reload caddy
   curl https://watch.example.com/health     # {"ok":true,"rooms":0}
   ```

6. In the app: open any title → **Watch Together** → server address `wss://watch.example.com/ws`.

## Limits

- Rooms live in memory; restarting the service ends open rooms (people just start a new one).
- 20 people per room; empty rooms are removed after 30 minutes.
- Everyone should pick the same server in the app so timestamps line up.
