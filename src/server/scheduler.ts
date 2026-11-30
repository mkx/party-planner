import type { SeriesService } from '../domain/service.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { DB } from '../db/db.ts';
import { dailyBackup } from '../db/backup.ts';

export interface Scheduler {
  /** Run all jobs once (exported for tests). */
  tick(): Promise<void>;
  /** Run soon (debounced): called after writes so pushes go out quickly. */
  kick(): void;
  stop(): void;
}

/**
 * Background jobs, every `intervalMs`:
 * deadline → line-up proposal, expired offers → next guest, reminders,
 * finishing/deleting old series, sending pushes.
 */
export function startScheduler(opts: {
  svc: SeriesService;
  notifier: Notifier;
  intervalMs?: number;
  retentionDays?: number;
  /** Write a daily backup of `db` into this directory. */
  backup?: { db: DB; dir: string };
  log?: { error: (...a: any[]) => void; info: (...a: any[]) => void };
}): Scheduler {
  const { svc, notifier, log = console } = opts;
  let running = false;
  let again = false;
  let kickTimer: NodeJS.Timeout | null = null;

  const tick = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const allocated = svc.autoAllocateDue();
      if (allocated.length) log.info(`line-up proposals created for ${allocated.join(', ')}`);
      svc.expireOffers();
      notifier.queueReminders();
      svc.stableSuggestions(); // "date X can be fixed" (once per line-up)
      const hk = svc.housekeeping(opts.retentionDays ?? 90);
      if (hk.deleted) log.info(`deleted ${hk.deleted} old series`);
      await notifier.flush();
      if (opts.backup) {
        const file = await dailyBackup(opts.backup.db, opts.backup.dir);
        if (file) log.info(`backup written: ${file}`);
      }
    } catch (e) {
      log.error(e);
    } finally {
      running = false;
      if (again) {
        again = false;
        void tick();
      }
    }
  };

  const interval = setInterval(tick, opts.intervalMs ?? 60_000);
  interval.unref();
  void tick();

  return {
    tick,
    kick() {
      if (kickTimer) return;
      kickTimer = setTimeout(() => {
        kickTimer = null;
        void tick();
      }, 2000);
      kickTimer.unref();
    },
    stop() {
      clearInterval(interval);
      if (kickTimer) clearTimeout(kickTimer);
    },
  };
}
