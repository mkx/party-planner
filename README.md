# Party Planner

Plan an event that runs as several **sessions with limited seats** (e.g. a dinner
for 6, held on several evenings). Friends join with a shared link, rank the dates
they like, a fair draw hands out the seats, and afterwards people book free seats
and confirm waitlist offers. Mobile first, in English, German, Swiss German,
French and Italian. See [PLAN.md](PLAN.md) for the full design.

## How it works

1. **You** create an event, add dates and send the invitation link.
2. **Guests** sign up with just a name and get a personal link. They put the
   dates they can attend in order; dates below the “only if needed” line are
   used only if it helps. Everyone sees everyone's choices live.
3. **At the deadline** a line-up is proposed automatically: everyone gets one
   date before anyone gets a second, favourites first, dates with too few
   people are dropped. You review it, move people, then publish.
4. **Afterwards** guests book free seats or join waitlists. When a seat frees
   up, the next person gets a push notification and has 24 h to confirm.

You can also add guests yourself (for people without the app), reserve seats
for them and answer offers on their behalf, and give co-hosts their own link.

## Deploy (into an existing docker-compose setup with Traefik)

This is meant for a server where one `docker-compose.yml` in a parent folder
runs all services, including Traefik (v2.x or v3.x, both tested) with TLS on
its `https` entrypoint and a `traefik-forward-auth@docker` middleware.

```
your-services/
├── docker-compose.yml      ← paste the party-planner block in here
├── …other services…
└── party-planner/          ← this repository
    ├── .env                ← app settings, only read by this service
    └── data/               ← database and backups
```

### 1. Check your forward-auth middleware

The organizer area relies on the middleware passing your email in the
`X-Forwarded-User` header. Where the `traefik-forward-auth` middleware is
defined (usually labels on the traefik-forward-auth service), it must contain
`authResponseHeaders`:

```yaml
- "traefik.http.middlewares.traefik-forward-auth.forwardauth.address=http://traefik-forward-auth:4181"
- "traefik.http.middlewares.traefik-forward-auth.forwardauth.authResponseHeaders=X-Forwarded-User"
```

Without it the app never learns who you are and the organizer area answers
“forbidden”. If traefik-forward-auth runs in its default mode, its login
callback is `/_oauth` on the same host; the snippet already routes that path
through the middleware.

### 2. Get the code and prepare folders

In the parent folder:

```sh
git clone https://github.com/mkx/party-planner.git
mkdir -p party-planner/data && sudo chown 1000:1000 party-planner/data
cp party-planner/.env.example party-planner/.env
```

The container runs as user 1000; without the `chown` it stops with a message
telling you so.

Edit `party-planner/.env` and set `OWNER_EMAIL` to the email traefik-forward-auth
reports for you. Only this person is organizer.

### 3. Paste the service

Copy the `party-planner:` block from
[`compose-snippet.yml`](compose-snippet.yml) into the `services:` section of your
parent `docker-compose.yml` and replace `party.mkrx.de` (three times) with your
hostname.

It uses the same label style as your other services (entrypoint `https`,
middleware `traefik-forward-auth@docker`, no TLS labels — TLS comes from the
entrypoint). Services in one compose file share its default network, so no
network settings are needed; if Traefik is attached to several networks,
uncomment the `traefik.docker.network` label at the end.

### 4. Create push notification keys (once)

```sh
docker compose build party-planner
docker compose run --rm --no-deps party-planner npx web-push generate-vapid-keys
```

Put both keys into `party-planner/.env` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`).
Keep them: new keys invalidate every existing notification subscription.
Without keys the app works, just without pushes.

### 5. Start

```sh
docker compose up -d party-planner
docker compose logs -f party-planner
```

Open `https://<your host>/admin`, log in and create the first event.

### Routing

| Path | Access |
|---|---|
| `/admin`, `/api/admin/*`, `/_oauth` | Through forward-auth; the app also checks `X-Forwarded-User == OWNER_EMAIL` |
| everything else | Public: guest pages, join links, co-host pages, static files, the organizer calendar feed (`/cal/<secret>.ics`, protected by its secret) |

Both routers first remove a client-supplied `X-Forwarded-User`; only
forward-auth can set it. The container publishes no port, runs as an
unprivileged user on a read-only filesystem and only writes to `data/`.

**Several domains:** use one domain for the links you share. Personal links and
notification settings are stored per domain on each phone, so guests switching
domains would set things up twice. If you still want more, change both `rule=`
lines, e.g. `(Host(`party.mkrx.de`) || Host(`fest.mkrx.de`))` (works on v2 and v3).

## Data, backups, updates

- Everything is in one SQLite file: `party-planner/data/party.db`.
- A backup is written every day to `party-planner/data/backups/party-YYYY-MM-DD.db`;
  the last 7 are kept. Include that folder in your server backups.
- An event is deleted automatically 90 days after its last date
  (`RETENTION_DAYS`).
- Update:
  ```sh
  git -C party-planner pull
  docker compose up -d --build party-planner
  ```

## Links and secrets

- The organizer calendar feed (dashboard → Calendar feed) must be reachable
  by Google's servers, so it is not behind forward-auth; its secret is in the
  path. The app masks it in its own log; if your Traefik access log is on, it
  may record it there. Create a new address if it ever leaks.

- Invitation, guest and co-host links carry their secret after `#`, so it is
  never sent to the server in the URL and never appears in Traefik or app logs.
- If an invitation link leaks, create a new one on the event page; people who
  already joined are not affected.
- Guest and co-host secrets are stored only as hashes. A lost guest link can be
  replaced by an organizer (“Create new personal link”).

## Notifications on phones

- **Android / desktop:** tap “Turn on notifications” on the page.
- **iPhone (iOS 16.4+):** open the personal link in Safari, tap Share →
  “Add to Home Screen”, open the app from the home screen and turn on
  notifications there. Do this from the *personal* page so the app opens it.

## Development

Node ≥ 22.18 runs the TypeScript sources directly — no build step.

```sh
npm install
npm test            # unit, API and translation tests
npm run typecheck
OWNER_EMAIL=me@example.ch npm start   # http://localhost:3000
```

Locally there is no forward-auth, so send the header yourself, e.g. with a
browser extension that sets `X-Forwarded-User: me@example.ch`.
