import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { DomainError, SeriesService } from '../domain/service.ts';
import { frontend } from './frontend.ts';
import { organizerFeed } from '../domain/calendar.ts';
import type { Notifier, Target } from '../notify/notifier.ts';

export interface AppOptions {
  svc: SeriesService;
  /** Email that traefik-forward-auth must report in X-Forwarded-User for owner routes. */
  ownerEmail?: string;
  logger?: boolean;
  /** Serve the web pages (default true). */
  frontend?: boolean;
  /** Push notifications (optional). */
  notifier?: Notifier;
  vapidPublicKey?: string;
  /** Called after every successful write, e.g. to send pushes promptly. */
  onWrite?: () => void;
}

const STATUS: Record<string, number> = { not_found: 404, forbidden: 403, invalid: 400, closed: 409, expired: 410 };
const LANGS = ['en', 'de', 'gsw', 'fr', 'it'];

/** Header the frontend sends on every write. Forces a CORS preflight, which blocks cross-site forms (CSRF). */
export const CSRF_HEADER = 'x-party-planner';

/** Request URL as logged: the calendar feed secret is replaced by ***. */
export const maskUrl = (url: string) => url.replace(/^\/cal\/[^/?]+/, '/cal/***');

type Body = Record<string, any>;
const body = (req: FastifyRequest) => (req.body ?? {}) as Body;
const params = (req: FastifyRequest) => req.params as Record<string, string>;

export function buildApp(opts: AppOptions): FastifyInstance {
  const { svc } = opts;
  const app = Fastify({
    // The calendar feed carries its secret in the path (calendar apps can't send headers): mask it in logs.
    logger: opts.logger
      ? { serializers: { req: (r: any) => ({ method: r.method, url: maskUrl(String(r.url)), remoteAddress: r.ip }) } }
      : false,
    bodyLimit: 64 * 1024,
    trustProxy: true,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof DomainError) return reply.code(STATUS[err.code] ?? 400).send({ error: err.code, message: err.message });
    if (err.validation) return reply.code(400).send({ error: 'invalid', message: err.message });
    // Client errors raised by Fastify or plugins (403 path refused, 404, 413 body too large, 415 …)
    // keep their status; only real failures become 500.
    const status = Number(err.statusCode);
    if (status >= 400 && status < 500) return reply.code(status).send({ error: status === 404 ? 'not_found' : status === 403 ? 'forbidden' : 'invalid' });
    app.log.error(err);
    return reply.code(500).send({ error: 'internal' });
  });

  app.addHook('onRequest', async (req, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    if (req.headers[CSRF_HEADER] !== '1') return reply.code(403).send({ error: 'forbidden', message: 'missing CSRF header' });
  });

  app.get('/healthz', async () => ({ ok: true }));

  // Organizer calendar feed for Google/Apple Calendar: public URL with a secret, all dates with their state.
  app.get('/cal/:file', async (req, reply) => {
    const file = params(req).file ?? '';
    const token = file.endsWith('.ics') ? file.slice(0, -4) : file;
    if (!svc.checkCalendarToken(token)) return reply.code(404).send({ error: 'not_found' });
    const lang = String((req.query as Record<string, string>).lang ?? 'en');
    const baseUrl = `${req.protocol}://${req.host}`;
    return reply
      .type('text/calendar; charset=utf-8')
      .header('cache-control', 'no-cache')
      .header('content-disposition', 'inline; filename="party-planner.ics"')
      .send(organizerFeed(svc, { lang, baseUrl }));
  });

  // API answers must never come from a browser cache (iOS Safari can be eager).
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  app.addHook('onResponse', async (req, reply) => {
    if (req.method !== 'GET' && reply.statusCode < 400) opts.onWrite?.();
  });

  // ───────────────────────── push ─────────────────────────

  app.get('/api/push/key', async (_req, reply) => {
    if (!opts.vapidPublicKey || !opts.notifier) return reply.code(404).send({ error: 'not_found', message: 'push not configured' });
    return { key: opts.vapidPublicKey };
  });

  /** PUT/DELETE <prefix>/push for one kind of recipient. `pageUrl`: where a test notification leads. */
  const pushRoutes = (r: FastifyInstance, target: (req: FastifyRequest) => Target, pageUrl: (req: FastifyRequest) => string) => {
    r.put('/push', { schema: { body: pushSchema } }, async (req, reply) => {
      if (!opts.notifier) return reply.code(404).send({ error: 'not_found', message: 'push not configured' });
      const b = body(req);
      opts.notifier.subscribe(target(req), b.subscription, b.lang ?? 'en');
      return { ok: true };
    });
    r.delete('/push', { schema: { body: obj({ endpoint: str(1000) }, ['endpoint']) } }, async (req) => {
      opts.notifier?.unsubscribe(target(req), body(req).endpoint);
      return { ok: true };
    });
    // POST (not GET) so the endpoint URL stays out of access logs.
    r.post('/push/status', { schema: { body: obj({ endpoint: str(1000) }, ['endpoint']) } }, async (req) => ({
      subscribed: !!opts.notifier?.isSubscribed(target(req), body(req).endpoint),
    }));
    r.post('/push/test', { schema: { body: obj({ endpoint: str(1000) }, ['endpoint']) } }, async (req, reply) => {
      if (!opts.notifier) return reply.code(404).send({ error: 'not_found', message: 'push not configured' });
      return { delivered: await opts.notifier.sendTest(target(req), body(req).endpoint, pageUrl(req)) };
    });
  };

  if (opts.frontend !== false) app.register(frontend);

  // ───────────────────────── owner (behind traefik-forward-auth) ─────────────────────────

  app.register(async (owner) => {
    owner.addHook('onRequest', async (req, reply) => {
      if (!opts.ownerEmail) return reply.code(503).send({ error: 'not_configured', message: 'OWNER_EMAIL not set' });
      const user = String(req.headers['x-forwarded-user'] ?? '').trim().toLowerCase();
      if (user !== opts.ownerEmail.trim().toLowerCase()) return reply.code(403).send({ error: 'forbidden' });
    });

    owner.get('/series', async () => ({ series: svc.listSeries() }));

    pushRoutes(owner, () => ({ owner: true }), () => '/admin');

    owner.get('/calendar', async () => ({ token: svc.calendarToken() }));
    owner.post('/calendar/regenerate', async () => ({ token: svc.regenerateCalendarToken() }));

    owner.post('/series', { schema: { body: seriesSettingsSchema(true) } }, async (req, reply) => {
      const b = body(req);
      const r = svc.createSeries(toSettings(b) as any);
      return reply.code(201).send({ id: r.id, joinSecret: r.joinSecret });
    });

    owner.delete('/series/:id', async (req) => {
      svc.deleteSeries(params(req).id!);
      return { ok: true };
    });

    owner.get('/series/:id/cohosts', async (req) => ({ cohosts: svc.listCohosts(params(req).id!) }));

    owner.post('/series/:id/cohosts', { schema: { body: obj({ label: str(40) }) } }, async (req, reply) => {
      const r = svc.addCohost(params(req).id!, body(req).label ?? '');
      return reply.code(201).send({ id: r.id, secret: r.secret });
    });

    owner.delete('/series/:id/cohosts/:cid', async (req) => {
      svc.revokeCohost(params(req).cid!);
      return { ok: true };
    });

    owner.register(async (m) => manageRoutes(m, svc, opts.notifier, (req) => params(req).id!, () => 'owner'), { prefix: '/series/:id' });
  }, { prefix: '/api/admin' });

  // ───────────────────────── co-host (secret in X-Cohost-Token) ─────────────────────────

  app.register(async (co) => {
    co.decorateRequest('seriesId', '');
    co.decorateRequest('cohostId', '');
    co.decorateRequest('cohostLabel', '');
    co.addHook('onRequest', async (req) => {
      const c = svc.cohostByToken(String(req.headers['x-cohost-token'] ?? ''));
      (req as any).seriesId = c.series_id;
      (req as any).cohostId = c.id;
      (req as any).cohostLabel = c.label;
    });
    pushRoutes(co, (req) => ({ cohostId: (req as any).cohostId }), (req) => `/h?s=${encodeURIComponent((req as any).seriesId)}`);
    manageRoutes(co, svc, opts.notifier, (req) => (req as any).seriesId, (req) => (req as any).cohostLabel || 'co-host');
  }, { prefix: '/api/cohost' });

  // ───────────────────────── join (public, secret in body) ─────────────────────────

  app.post('/api/join/:seriesId/info', { schema: { body: obj({ secret: str(64) }, ['secret']) } }, async (req) => {
    const s = svc.checkJoin(params(req).seriesId!, body(req).secret);
    const v = svc.view(s.id);
    // A date-limited link shows only its dates, and counts only guests interested in those.
    const only = svc.linkSessions(s.linkId);
    const sessions = only ? v.sessions.filter((x) => only.has(x.id)) : v.sessions;
    const guestCount = only
      ? v.guests.filter((g) => g.ranking.some((r) => only.has(r.sessionId)) || sessions.some((x) => seatedIn(x, g.id))).length
      : v.guests.length;
    return {
      plusOne: s.plusOne,
      series: guestSeries(v.series, sessions),
      sessions: sessions.map(({ id, startsAt, endsAt, capacity, status, final }) => ({ id, startsAt, endsAt, capacity, status, final })),
      guestCount,
    };
  });

  app.post(
    '/api/join/:seriesId',
    { schema: { body: obj({ secret: str(64), name: str(60), lang: { enum: LANGS }, companionName: { type: 'string', maxLength: 60 } }, ['secret', 'name']) } },
    async (req, reply) => {
      const b = body(req);
      const r = svc.join(params(req).seriesId!, b.secret, b.name, b.lang ?? 'en', b.companionName || undefined);
      return reply.code(201).send({ guestId: r.guestId, secret: r.secret });
    },
  );

  // ───────────────────────── guest (secret in X-Guest-Token) ─────────────────────────

  app.register(async (g) => {
    g.decorateRequest('guest', null);
    g.addHook('onRequest', async (req) => {
      (req as any).guest = svc.guestByToken(String(req.headers['x-guest-token'] ?? ''));
    });
    const me = (req: FastifyRequest) => (req as any).guest as Record<string, any>;

    g.get('/', async (req) => {
      const guest = me(req);
      if (guest.manual && !guest.claimed_at) svc.claim(guest.id);
      return guestView(svc, guest.id, guest.series_id);
    });

    g.patch('/', { schema: { body: obj({ lang: { enum: LANGS }, aloneOk: { type: 'boolean' } }) } }, async (req) => {
      const b = body(req);
      if (b.lang) svc.setLang(me(req).id, b.lang);
      if (b.aloneOk !== undefined) svc.setAloneOk(me(req).id, b.aloneOk);
      return { ok: true };
    });

    // +1: add, remove, and a personal link for the companion.
    g.put('/companion', { schema: { body: obj({ name: str(60) }, ['name']) } }, async (req, reply) => {
      const r = svc.addCompanion(me(req).id, body(req).name);
      return reply.code(201).send({ guestId: r.guestId });
    });
    g.delete('/companion', async (req) => {
      const c = svc.companionOf(me(req).id);
      if (c) svc.removeGuest(c.id);
      return { ok: true };
    });
    g.post('/companion/link', async (req) => {
      const c = svc.companionOf(me(req).id);
      if (!c) throw new DomainError('not_found', 'no +1');
      return { secret: svc.regenerateGuestLink(c.id) };
    });

    g.delete('/', async (req) => {
      svc.removeGuest(me(req).id);
      return { ok: true };
    });

    g.put('/preferences', { schema: { body: preferencesSchema } }, async (req) => {
      svc.setPreferences(me(req).id, body(req) as any);
      return guestView(svc, me(req).id, me(req).series_id);
    });

    g.post('/sessions/:sid/book', async (req) => ({ state: svc.book(me(req).id, params(req).sid!) }));

    g.delete('/sessions/:sid', async (req) => {
      const stay = (req.query as Record<string, string>).companion === 'stay';
      svc.leave(me(req).id, params(req).sid!, { companion: stay ? 'stay' : 'leave' });
      return { ok: true };
    });

    g.post('/sessions/:sid/offer', { schema: { body: obj({ accept: { type: 'boolean' } }, ['accept']) } }, async (req) => ({
      result: svc.respondOffer(me(req).id, params(req).sid!, body(req).accept),
    }));

    // Who brings what: only guests coming to that date (checked in BringService).
    g.post('/sessions/:sid/items', { schema: { body: obj({ name: str(60), note: { type: 'string', maxLength: 120 } }, ['name']) } }, async (req, reply) => {
      const b = body(req);
      return reply.code(201).send({ id: svc.bring.addItem(me(req).series_id, params(req).sid!, b.name, b.note, me(req).id) });
    });
    g.put('/items/:iid/claim', { schema: { body: obj({ note: { type: 'string', maxLength: 80 } }) } }, async (req) => {
      svc.bring.claim(me(req).series_id, params(req).iid!, me(req).id, body(req).note);
      return { ok: true };
    });
    g.delete('/items/:iid/claim', async (req) => {
      svc.bring.unclaim(me(req).series_id, params(req).iid!, me(req).id, true);
      return { ok: true };
    });
    g.delete('/items/:iid', async (req) => {
      svc.bring.removeItem(me(req).series_id, params(req).iid!, me(req).id);
      return { ok: true };
    });

    pushRoutes(g, (req) => ({ guestId: me(req).id }), (req) => `/g?s=${encodeURIComponent(me(req).series_id)}`);
  }, { prefix: '/api/guest' });

  return app;
}

/** Series management, shared by owner and co-hosts. */
function manageRoutes(
  m: FastifyInstance,
  svc: SeriesService,
  notifier: Notifier | undefined,
  seriesOf: (req: FastifyRequest) => string,
  senderOf: (req: FastifyRequest) => string,
) {
  // Every guest/session id in a route must belong to the caller's series.
  const guestIn = (req: FastifyRequest) => {
    const gid = params(req).gid!;
    if (svc.view(seriesOf(req)).guests.every((g) => g.id !== gid)) throw new DomainError('not_found', 'guest not found');
    return gid;
  };
  const sessionIn = (req: FastifyRequest, sid = params(req).sid!) => {
    if (!svc.sessionBelongs(sid, seriesOf(req))) throw new DomainError('not_found', 'session not found');
    return sid;
  };

  m.get('', async (req) => ({
    ...svc.view(seriesOf(req)),
    links: svc.listLinks(seriesOf(req)),
    bring: svc.bring.view(seriesOf(req)),
    joinSecret: svc.joinSecret(seriesOf(req)),
    joinPlusSecret: svc.joinPlusSecret(seriesOf(req)),
    location: svc.location(seriesOf(req)),
    pushDevices: notifier?.guestDeviceCounts(seriesOf(req)) ?? {},
    // Live proposal with stability per date while the preference round runs.
    live: svc.series(seriesOf(req)).status === 'preferences' ? svc.liveLineup(seriesOf(req)) : null,
    pushEnabled: !!notifier,
  }));

  // Who brings what (organizers): template, per-date items, claims on behalf of guests.
  const itemBody = { schema: { body: obj({ name: str(60), note: { type: 'string', maxLength: 120 } }, ['name']) } };
  m.post('/bring/template', itemBody, async (req, reply) => {
    const b = body(req);
    return reply.code(201).send({ id: svc.bring.addTemplateItem(seriesOf(req), b.name, b.note) });
  });
  m.delete('/bring/template/:tid', async (req) => {
    svc.bring.removeTemplateItem(seriesOf(req), params(req).tid!);
    return { ok: true };
  });
  m.post('/sessions/:sid/items', itemBody, async (req, reply) => {
    const b = body(req);
    return reply.code(201).send({ id: svc.bring.addItem(seriesOf(req), sessionIn(req), b.name, b.note) });
  });
  m.patch('/items/:iid', itemBody, async (req) => {
    const b = body(req);
    svc.bring.updateItem(seriesOf(req), params(req).iid!, b.name, b.note);
    return { ok: true };
  });
  m.delete('/items/:iid', async (req) => {
    svc.bring.removeItem(seriesOf(req), params(req).iid!);
    return { ok: true };
  });
  m.put('/items/:iid/claims/:gid', { schema: { body: obj({ note: { type: 'string', maxLength: 80 } }) } }, async (req) => {
    svc.bring.claim(seriesOf(req), params(req).iid!, guestIn(req), body(req).note);
    return { ok: true };
  });
  m.delete('/items/:iid/claims/:gid', async (req) => {
    svc.bring.unclaim(seriesOf(req), params(req).iid!, guestIn(req));
    return { ok: true };
  });

  // Messages to guests: stored (visible on their page) and pushed right away.
  m.get('/messages', async (req) => ({ messages: svc.listMessages(seriesOf(req)) }));
  m.post(
    '/messages',
    {
      schema: {
        body: obj(
          {
            text: { type: 'string', minLength: 1, maxLength: 500 },
            to: obj({ all: { type: 'boolean' }, sessionId: str(32), guestIds: { type: 'array', maxItems: 500, items: str(32) } }),
          },
          ['text', 'to'],
        ),
      },
    },
    async (req, reply) => {
      const b = body(req);
      const seriesId = seriesOf(req);
      const recipients = svc.messageRecipients(seriesId, b.to);
      const id = svc.saveMessage(seriesId, b.text, senderOf(req), recipients);
      const devices = notifier ? await notifier.sendMessage(seriesId, recipients, b.text.trim()) : {};
      svc.setMessageDelivery(id, devices);
      return reply.code(201).send({ id, recipients: recipients.map((g) => ({ guestId: g, devices: devices[g] ?? 0 })) });
    },
  );

  m.patch('', { schema: { body: seriesSettingsSchema(false) } }, async (req) => {
    svc.updateSeries(seriesOf(req), toSettings(body(req)));
    return { ok: true };
  });

  // Body optional: { plusOne: true } renews the "+1" invitation link instead of the normal one.
  m.post('/join-link', async (req) => ({
    joinSecret: svc.regenerateJoin(seriesOf(req), body(req).plusOne === true),
  }));

  // Further invitation links: name, +1 allowed, all dates (sessionIds null) or only chosen dates.
  const linkBody = (required: string[]) => ({
    schema: {
      body: obj(
        {
          label: { type: 'string', maxLength: 60 },
          plusOne: { type: 'boolean' },
          sessionIds: { type: ['array', 'null'], maxItems: 200, items: str(32) },
        },
        required,
      ),
    },
  });
  const linkIn = (req: FastifyRequest) => params(req).lid!;
  m.post('/links', linkBody(['label', 'plusOne', 'sessionIds']), async (req, reply) => {
    const b = body(req);
    return reply.code(201).send(svc.createLink(seriesOf(req), { label: b.label, plusOne: b.plusOne, sessionIds: b.sessionIds }));
  });
  m.patch('/links/:lid', linkBody([]), async (req) => {
    svc.updateLink(seriesOf(req), linkIn(req), body(req));
    return { ok: true };
  });
  m.post('/links/:lid/regenerate', async (req) => ({ secret: svc.regenerateLink(seriesOf(req), linkIn(req)) }));
  m.post('/links/:lid/revoke', async (req) => {
    svc.revokeLink(seriesOf(req), linkIn(req));
    return { ok: true };
  });

  m.put('/guests/:gid/plus-one', { schema: { body: obj({ allowed: { type: 'boolean' } }, ['allowed']) } }, async (req) => {
    svc.setPlusOne(guestIn(req), body(req).allowed);
    return { ok: true };
  });
  m.put('/guests/:gid/companion', { schema: { body: obj({ name: str(60) }, ['name']) } }, async (req, reply) => {
    const r = svc.addCompanion(guestIn(req), body(req).name, { byOrganizer: true });
    return reply.code(201).send({ guestId: r.guestId, secret: r.secret });
  });

  m.post(
    '/sessions',
    {
      schema: {
        body: obj(
          { startsAt: dt, endsAt: dt, capacity: { type: ['integer', 'null'], minimum: 1 }, linkIds: { type: 'array', maxItems: 100, items: str(32) } },
          ['startsAt', 'endsAt'],
        ),
      },
    },
    async (req, reply) => {
      const b = body(req);
      return reply.code(201).send({ id: svc.addSession(seriesOf(req), b as any) });
    },
  );

  m.post('/sessions/:sid/cancel', async (req) => {
    svc.cancelSession(sessionIn(req));
    return { ok: true };
  });

  // Fix the line-up of a single date (force: even if not stable) / undo it.
  m.post('/sessions/:sid/finalize', { schema: { body: obj({ force: { type: 'boolean' } }) } }, async (req) => {
    svc.finalize(sessionIn(req), { force: !!body(req).force });
    return { ok: true };
  });
  m.post('/sessions/:sid/reopen', async (req) => {
    svc.reopen(sessionIn(req));
    return { ok: true };
  });

  m.put('/sessions/:sid/keep', { schema: { body: obj({ keep: { type: 'boolean' } }, ['keep']) } }, async (req) => {
    svc.setKeep(sessionIn(req), body(req).keep);
    return { ok: true };
  });

  m.post('/guests', { schema: { body: obj({ name: str(60), lang: { enum: LANGS } }, ['name']) } }, async (req, reply) => {
    const b = body(req);
    const r = svc.addManualGuest(seriesOf(req), b.name, b.lang ?? 'en');
    return reply.code(201).send({ guestId: r.guestId, secret: r.secret });
  });

  m.delete('/guests/:gid', async (req) => {
    svc.removeGuest(guestIn(req));
    return { ok: true };
  });

  m.post('/guests/:gid/link', async (req) => ({ secret: svc.regenerateGuestLink(guestIn(req)) }));

  m.put('/guests/:gid/preferences', { schema: { body: preferencesSchema } }, async (req) => {
    svc.setPreferences(guestIn(req), body(req) as any, { byOrganizer: true });
    return { ok: true };
  });

  m.put('/guests/:gid/reservations/:sid', async (req) => {
    svc.reserve(guestIn(req), sessionIn(req));
    return { ok: true };
  });

  m.delete('/guests/:gid/reservations/:sid', async (req) => {
    svc.unreserve(guestIn(req), sessionIn(req));
    return { ok: true };
  });

  m.post('/guests/:gid/sessions/:sid/assign', async (req) => {
    svc.assign(guestIn(req), sessionIn(req));
    return { ok: true };
  });

  m.delete('/guests/:gid/sessions/:sid', async (req) => {
    svc.leave(guestIn(req), sessionIn(req));
    return { ok: true };
  });

  m.post('/guests/:gid/sessions/:sid/offer', { schema: { body: obj({ accept: { type: 'boolean' } }, ['accept']) } }, async (req) => ({
    result: svc.respondOffer(guestIn(req), sessionIn(req), body(req).accept),
  }));

  m.post('/allocation', { schema: { body: obj({ seed: { type: 'integer', minimum: 0 } }) } }, async (req) => {
    const seed = body(req).seed;
    svc.runAllocation(seriesOf(req), seed);
    return svc.proposal(seriesOf(req));
  });

  m.get('/allocation', async (req) => svc.proposal(seriesOf(req)));

  m.post(
    '/allocation/move',
    { schema: { body: obj({ guestId: str(32), from: { type: ['string', 'null'] }, to: { type: ['string', 'null'] } }, ['guestId']) } },
    async (req) => {
      const b = body(req);
      for (const sid of [b.from, b.to]) if (sid) sessionIn(req, sid);
      return { result: svc.moveInProposal(seriesOf(req), b.guestId, b.from ?? null, b.to ?? null) };
    },
  );

  m.post('/publish', async (req) => {
    svc.publish(seriesOf(req));
    return { ok: true };
  });
}

type View = ReturnType<SeriesService['view']>;

/**
 * Guests never see whether anyone's dates are limited: "up to n dates" is capped at the dates
 * shown, the same way for everyone, so a guest with fewer dates doesn't read "up to 3" over 2.
 */
const guestSeries = (series: View['series'], sessions: View['sessions']) => ({
  ...series,
  maxPerGuest: Math.max(1, Math.min(series.maxPerGuest, sessions.filter((x) => x.status !== 'cancelled').length)),
});
const seatedIn = (x: View['sessions'][number], gid: string) =>
  x.confirmed.includes(gid) || x.waitlist.includes(gid) || x.offered.some((o) => o.guestId === gid);

/**
 * The view for a guest whose invitation link shows only some dates: other dates don't exist
 * for them, and of the other guests they see only those interested in or seated on their dates
 * (plus their own +1 or host), with rankings and wishes reduced to what they may see.
 */
function limitView(v: View, guestId: string, visible: Set<string>): View {
  const sessions = v.sessions.filter((x) => visible.has(x.id));
  const seen = new Set(
    v.guests
      .filter((g) => g.id === guestId || g.ranking.some((r) => visible.has(r.sessionId)) || g.reserved.some((r) => visible.has(r)) || sessions.some((x) => seatedIn(x, g.id)))
      .map((g) => g.id),
  );
  for (const g of v.guests) if (seen.has(g.id) && g.companionOf) seen.add(g.companionOf);
  for (const g of v.guests) if (g.companionOf && seen.has(g.companionOf)) seen.add(g.id);
  const guests = v.guests
    .filter((g) => seen.has(g.id))
    .map((g) => ({
      ...g,
      ranking: g.ranking.filter((r) => visible.has(r.sessionId)),
      wishes: g.wishes.filter((w) => seen.has(w)),
      reserved: g.reserved.filter((r) => visible.has(r)),
    }));
  return { ...v, sessions, guests };
}

const withoutLink = ({ linkId: _, ...g }: View['guests'][number]) => g;

function guestView(svc: SeriesService, guestId: string, seriesId: string) {
  const visible = svc.visibleSessions(guestId);
  const v = visible ? limitView(svc.view(seriesId), guestId, visible) : svc.view(seriesId);
  const me = v.guests.find((g) => g.id === guestId)!;
  const bring = svc.bring.view(seriesId);
  if (visible) for (const sid of Object.keys(bring.sessions)) if (!visible.has(sid)) delete bring.sessions[sid];
  type Seat = { sessionId: string; state: 'confirmed' | 'offered' | 'waitlist'; expires?: string; position?: number };
  const seats = v.sessions.flatMap((s): Seat[] => {
    if (s.confirmed.includes(guestId)) return [{ sessionId: s.id, state: 'confirmed' }];
    const offer = s.offered.find((o) => o.guestId === guestId);
    if (offer) return [{ sessionId: s.id, state: 'offered', expires: offer.expires }];
    const pos = s.waitlist.indexOf(guestId);
    if (pos >= 0) return [{ sessionId: s.id, state: 'waitlist', position: pos + 1 }];
    return [];
  });
  return {
    ...v,
    series: guestSeries(v.series, v.sessions),
    // Which invitation link someone used is for organizers only.
    guests: v.guests.map(withoutLink),
    bring,
    me: { ...withoutLink(me), lang: svc.guestLang(guestId), seats },
    messages: svc.guestMessages(guestId),
    // Only for guests with a confirmed seat; never part of the shared view or the join page.
    location: svc.locationFor(guestId),
  };
}

// ───────────────────────── schema helpers ─────────────────────────

const str = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const dt = { type: 'string', format: 'date-time' };
const obj = (properties: Record<string, object>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const pushSchema = obj(
  {
    subscription: obj(
      {
        endpoint: { type: 'string', minLength: 10, maxLength: 1000 },
        expirationTime: { type: ['number', 'null'] },
        keys: obj({ p256dh: str(200), auth: str(100) }, ['p256dh', 'auth']),
      },
      ['endpoint', 'keys'],
    ),
    lang: { enum: LANGS },
  },
  ['subscription'],
);

const preferencesSchema = obj(
  {
    ranking: {
      type: 'array',
      maxItems: 100,
      items: obj({ sessionId: str(32), comment: { type: 'string', maxLength: 200 } }, ['sessionId']),
    },
    aboveDivider: { type: 'integer', minimum: 0 },
    desired: { type: 'integer', minimum: 0 },
    wishes: { type: 'array', maxItems: 10, items: str(32) },
  },
  ['ranking', 'aboveDivider', 'desired'],
);

function seriesSettingsSchema(create: boolean) {
  return obj(
    {
      title: str(100),
      description: { type: 'string', maxLength: 4000 },
      capacity: { type: 'integer', minimum: 1, maximum: 500 },
      minToRun: { type: 'integer', minimum: 0, maximum: 500 },
      maxPerGuest: { type: 'integer', minimum: 1, maximum: 100 },
      deadline: { type: ['string', 'null'], format: 'date-time' },
      offerHours: { type: 'integer', minimum: 1, maximum: 168 },
      locationAddress: { type: 'string', maxLength: 300 },
      locationNotes: { type: 'string', maxLength: 1000 },
    },
    create ? ['title'] : [],
  );
}

function toSettings(b: Body) {
  const out: Record<string, unknown> = {};
  for (const k of ['title', 'description', 'capacity', 'minToRun', 'maxPerGuest', 'offerHours', 'locationAddress', 'locationNotes'])
    if (b[k] !== undefined) out[k] = b[k];
  if (b.deadline !== undefined) out.deadline = b.deadline === null ? null : new Date(b.deadline).toISOString();
  return out;
}

export type { FastifyReply };
