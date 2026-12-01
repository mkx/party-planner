// Fair seat allocation for a series. Pure function: no I/O, deterministic for a given seed.

export interface SessionInput {
  id: string;
  capacity: number;
  start: string; // ISO date-time, used for stable tie-breaks
}

export interface GuestInput {
  id: string;
  /** How many sessions the guest would like (capped by series max). */
  desired: number;
  /** Session ids in preference order. Unlisted = can't attend. */
  ranking: string[];
  /** Number of entries in `ranking` above the "only if needed" divider. */
  aboveDivider: number;
  /** Soft wish: guest ids they'd like to share a session with. */
  wishes?: string[];
  /** +1: a companion who always comes along (same dates). Takes a second seat. */
  companionId?: string;
  /** With a companion: may the guest be placed alone if only one seat is left? */
  aloneOk?: boolean;
}

export interface Reservation {
  guestId: string;
  sessionId: string;
}

export interface AllocationInput {
  sessions: SessionInput[];
  guests: GuestInput[];
  reservations?: Reservation[];
  maxPerGuest: number;
  minToRun: number;
  seed: number;
  /** Sessions the organizer insists on keeping even when under minimum. */
  keepSessions?: string[];
}

export interface AllocationResult {
  seats: Record<string, string[]>; // sessionId -> guestIds (confirmed)
  waitlists: Record<string, string[]>; // sessionId -> guestIds in order
  dropped: string[]; // sessions dropped for being under minimum
  displacedReservations: Reservation[]; // reservations in dropped sessions
  unmet: Record<string, number>; // guestId -> seats wanted but not given
  wishesMet: Record<string, string[]>; // guestId -> wished guests sharing a session
}

/** mulberry32 PRNG */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface RunResult {
  seats: Map<string, string[]>;
  count: Map<string, number>;
}

export function allocate(input: AllocationInput): AllocationResult {
  const keep = new Set(input.keepSessions ?? []);
  const active = new Set(input.sessions.map((s) => s.id));
  const dropped: string[] = [];

  // Random tie-break key per guest, fixed for the whole allocation.
  const rand = rng(input.seed);
  const tieKey = new Map<string, number>();
  for (const g of [...input.guests].sort((a, b) => a.id.localeCompare(b.id))) tieKey.set(g.id, rand());

  let run = runOnce(input, active, tieKey);

  // Drop under-minimum sessions one at a time (weakest first), then re-run.
  for (;;) {
    const under = input.sessions.filter(
      (s) => active.has(s.id) && !keep.has(s.id) && (run.seats.get(s.id)?.length ?? 0) < input.minToRun,
    );
    if (under.length === 0) break;
    under.sort(
      (a, b) =>
        (run.seats.get(a.id)?.length ?? 0) - (run.seats.get(b.id)?.length ?? 0) ||
        interest(input, a.id) - interest(input, b.id) || // least wanted first
        b.start.localeCompare(a.start),
    );
    const victim = under[0]!.id;
    active.delete(victim);
    dropped.push(victim);
    run = runOnce(input, active, tieKey);
  }

  const byId = new Map(input.sessions.map((s) => [s.id, s]));
  const seats: Record<string, string[]> = {};
  for (const id of active) seats[id] = run.seats.get(id) ?? [];

  // Waitlists: guests still wanting seats, on full sessions they ranked.
  const waitEntries = new Map<string, { guest: GuestInput; pos: number }[]>();
  const unmet: Record<string, number> = {};
  for (const g of input.guests) {
    const want = Math.min(g.desired, input.maxPerGuest) - (run.count.get(g.id) ?? 0);
    if (want <= 0) continue;
    unmet[g.id] = want;
    g.ranking.forEach((sid, pos) => {
      if (!active.has(sid)) return;
      const seated = seats[sid]!;
      if (seated.includes(g.id)) return;
      const needed = g.companionId && !g.aloneOk ? 2 : 1;
      if (byId.get(sid)!.capacity - seated.length >= needed) return; // there was room: not waiting
      const list = waitEntries.get(sid) ?? [];
      list.push({ guest: g, pos });
      waitEntries.set(sid, list);
    });
  }
  const waitlists: Record<string, string[]> = {};
  for (const id of active) {
    const list = waitEntries.get(id) ?? [];
    list.sort(
      (a, b) =>
        (run.count.get(a.guest.id) ?? 0) - (run.count.get(b.guest.id) ?? 0) ||
        Number(b.pos < b.guest.aboveDivider) - Number(a.pos < a.guest.aboveDivider) ||
        a.pos - b.pos ||
        tieKey.get(a.guest.id)! - tieKey.get(b.guest.id)!,
    );
    waitlists[id] = list.map((e) => e.guest.id);
  }

  const wishesMet: Record<string, string[]> = {};
  for (const g of input.guests) {
    if (!g.wishes?.length) continue;
    const met = new Set<string>();
    for (const sid of active)
      if (seats[sid]!.includes(g.id)) for (const w of g.wishes) if (seats[sid]!.includes(w)) met.add(w);
    wishesMet[g.id] = [...met];
  }

  const displacedReservations = (input.reservations ?? []).filter((r) => dropped.includes(r.sessionId));
  return { seats, waitlists, dropped, displacedReservations, unmet, wishesMet };
}

/** How many guests ranked the session above their divider (used to pick which session to drop). */
function interest(input: AllocationInput, sid: string): number {
  return input.guests.filter((g) => g.ranking.indexOf(sid) > -1 && g.ranking.indexOf(sid) < g.aboveDivider).length;
}

function runOnce(input: AllocationInput, active: Set<string>, tieKey: Map<string, number>): RunResult {
  const cap = new Map(input.sessions.map((s) => [s.id, s.capacity]));
  const seats = new Map<string, string[]>();
  for (const id of active) seats.set(id, []);
  const count = new Map<string, number>();
  const has = (gid: string, sid: string) => seats.get(sid)?.includes(gid) ?? false;

  // 1. Reservations (organizer decision: may exceed capacity).
  for (const r of input.reservations ?? []) {
    if (!active.has(r.sessionId) || has(r.guestId, r.sessionId)) continue;
    seats.get(r.sessionId)!.push(r.guestId);
    count.set(r.guestId, (count.get(r.guestId) ?? 0) + 1);
  }

  const guests = input.guests;
  const target = (g: GuestInput) => Math.min(g.desired, input.maxPerGuest);

  // 2. Rounds with deferred acceptance inside each round.
  for (let round = 1; round <= input.maxPerGuest; round++) {
    const candidates = guests.filter((g) => (count.get(g.id) ?? 0) < round && target(g) >= round);
    if (candidates.length === 0) continue;

    const startCount = new Map(candidates.map((g) => [g.id, count.get(g.id) ?? 0]));
    const prio = (g: GuestInput, sid: string) => {
      const pos = g.ranking.indexOf(sid);
      const wish = (g.wishes ?? []).some((w) => has(w, sid)) ? 0 : 1;
      return [startCount.get(g.id)!, pos < g.aboveDivider ? 0 : 1, pos, wish, tieKey.get(g.id)!];
    };
    const cmp = (sid: string) => (a: GuestInput, b: GuestInput) => {
      const pa = prio(a, sid);
      const pb = prio(b, sid);
      for (let i = 0; i < pa.length; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
      return 0;
    };

    const next = new Map<string, number>(); // next ranking index to propose to
    // Tentative holds this round; w = seats taken (2 for a pair, 1 for a single or a split pair).
    const held = new Map<string, { g: GuestInput; w: number }[]>();
    const free = (sid: string) => cap.get(sid)! - seats.get(sid)!.length;
    let queue = [...candidates];

    while (queue.length) {
      const g = queue.shift()!;
      let i = next.get(g.id) ?? 0;
      while (i < g.ranking.length) {
        const sid = g.ranking[i]!;
        i++;
        if (!active.has(sid) || has(g.id, sid) || free(sid) <= 0) continue;
        const list = [...(held.get(sid) ?? []), { g, w: 0 }];
        const order = cmp(sid);
        list.sort((a, b) => order(a.g, b.g));
        // Fill by priority: a pair takes two seats, or one if it may split and only one is left.
        // Whoever doesn't fit (maybe g itself) moves on to their next choice.
        let room = free(sid);
        const keep: { g: GuestInput; w: number }[] = [];
        for (const e of list) {
          const size = e.g.companionId ? 2 : 1;
          if (size <= room) keep.push({ g: e.g, w: size });
          else if (e.g.aloneOk && room >= 1) keep.push({ g: e.g, w: 1 });
          else {
            queue.push(e.g);
            continue;
          }
          room -= keep.at(-1)!.w;
        }
        held.set(sid, keep);
        next.set(g.id, i);
        break;
      }
    }

    for (const [sid, list] of held)
      for (const { g, w } of list) {
        seats.get(sid)!.push(g.id);
        if (w === 2) seats.get(sid)!.push(g.companionId!);
        count.set(g.id, (count.get(g.id) ?? 0) + 1);
      }
  }

  return { seats, count };
}
