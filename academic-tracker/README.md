# ClassPulse — Student & Class Rep Workspace

Self-hosted Node.js (22.5+/24+) + built-in SQLite (`node:sqlite`) attendance tracker and Class Representative PDF/notes hub with zero npm dependencies.

## Features & Security
- **Student Accounts (1 per IP):** Public registration creates `student` accounts only and enforces one account per IP address (`idx_one_account_per_ip` + server IP validation).
- **Sole Class Representative:** Database-enforced unique index (`idx_single_cr`) ensures at most one CR exists at any time, assigned exclusively by the Admin.
- **Hidden Secret Admin Portal:** Admin login is absent from student screens and `/admin` returns `404`. Admin access lives only at `ADMIN_PATH` (configured via env var or auto-generated on first boot).
- **Hardened HTTP:** `scrypt` salted password hashes, `HttpOnly` + `SameSite=Lax` (+ `Secure` in HTTPS) session cookies, CSRF tokens, rate limiting, `%PDF-` magic-byte checks, and CSP headers.

## Local Run
```bash
npm start
```
Open `http://localhost:3000`.

## Hosting Online

Because ClassPulse stores accounts in SQLite (`$DATA_DIR/classpulse.db`) and uploaded PDFs on disk (`$DATA_DIR/pdfs`), deploy it to a platform with a **persistent disk/volume** (such as Render, Railway, Fly.io, or a Docker VPS).

### Required Environment Variables in Production
| Variable | Example | Notes |
| --- | --- | --- |
| `PORT` | `3000` | Provided automatically by most hosts |
| `DATA_DIR` | `/data` | Mount a persistent volume here |
| `TRUST_PROXY` | `true` | Required behind Render/Railway/Nginx/Cloudflare so per-IP signup checks use the real visitor IP |
| `TRUSTED_PROXY_HOPS` | `1` | Number of reverse proxies in front of Node |
| `FORCE_SECURE_COOKIES` | `true` | Enables `Secure` cookie flag over HTTPS |
| `ADMIN_PATH` | `/vault-9x4k2m` | Secret unpredictable URL path for Admin login (must not be `/admin`) |
| `ADMIN_ROLL_NO` | `ADMIN` | Admin login ID |
| `ADMIN_PASSWORD` | `your-strong-password` | Strong password for the Admin account |

### Option 1: Deploy with Docker (Any VPS / Fly.io / Railway)
```bash
docker build -t classpulse .
docker run -d --name classpulse \
  -p 3000:3000 \
  -v classpulse_data:/data \
  -e ADMIN_PATH="/vault-9x4k2m" \
  -e ADMIN_ROLL_NO="ADMIN" \
  -e ADMIN_PASSWORD="replace-with-strong-password" \
  -e TRUST_PROXY=true \
  -e FORCE_SECURE_COOKIES=true \
  classpulse
```

### Option 2: Deploy to Render
1. Push this directory to a GitHub repository (`.gitignore` excludes `data/` and `.env`).
2. In Render, choose **New + -> Blueprint** (uses `render.yaml`, which mounts `/data` for SQLite & PDFs).
3. When prompted for `ADMIN_PASSWORD` and `ADMIN_PATH` (e.g. `/vault-9x4k2m`), enter strong secret values.
4. Once deployed, students use `https://your-app.onrender.com/` and you access the Admin Console at `https://your-app.onrender.com<ADMIN_PATH>`.
