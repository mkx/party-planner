// Push notification texts. {series} is the event title; {date} a session; {until} a deadline.

export type Lang = 'en' | 'de' | 'gsw' | 'fr' | 'it';
type Text = { title: string; body: string };
const KINDS = [
  'lineup_published',
  'seat_offered',
  'offer_reminder',
  'seat_assigned',
  'session_cancelled',
  'deadline_reminder',
  'session_reminder',
  'session_reminder_bring',
  'allocation_ready',
  'offer_for_manual_guest',
  'organizer_message',
  'test',
  'date_fixed',
  'date_fixed_waitlist',
  'date_reopened',
  'date_stable',
  'location_changed',
] as const;
export type Kind = (typeof KINDS)[number];
type Dict = Record<Kind, Text> & { lines: Record<string, string>; more: string; digestTitle: string; nowOpen: string };
export const isKind = (k: string): k is Kind => (KINDS as readonly string[]).includes(k);

const en: Dict = {
  lineup_published: { title: '{series}: the line-up is out', body: 'See which dates you got.' },
  seat_offered: { title: '{series}: a seat is free for you!', body: '{date} – please confirm by {until}.' },
  offer_reminder: { title: '{series}: your seat offer expires soon', body: '{date} – confirm by {until}.' },
  seat_assigned: { title: '{series}: you’re in', body: '{date}' },
  session_cancelled: { title: '{series}: date cancelled', body: '{date} is cancelled.' },
  deadline_reminder: { title: '{series}: your preferences are missing', body: 'Please choose your dates by {until}.' },
  session_reminder: { title: '{series}: see you soon!', body: '{date}' },
  session_reminder_bring: { title: '{series}: see you soon!', body: '{date} – you’re bringing: {items}' },
  allocation_ready: { title: '{series}: line-up ready for review', body: 'Check it and publish it.' },
  offer_for_manual_guest: { title: '{series}: seat offer for {name}', body: '{date} – answer for them by {until}.' },
  organizer_message: { title: '{series}: message from the organizers', body: '{text}' },
  date_fixed: { title: '{series}: your date is fixed', body: '{date} – see you there!' },
  date_fixed_waitlist: { title: '{series}: {date} is full', body: 'You’re on the waitlist and will be notified if a seat frees up. Your other dates are still open.' },
  date_reopened: { title: '{series}: {date} is open again', body: 'The line-up for this date will be decided later.' },
  location_changed: { title: '{series}: the location has changed', body: 'Open your page to see where the party is now.' },
  date_stable: { title: '{series}: {date} is ready to be fixed', body: 'The line-up won’t change anymore – open it to fix this date.' },
  test: { title: 'Party Planner', body: 'Test notification – it works! 🎉' },
  digestTitle: '{series}: {n} updates',
  more: '… and {n} more',
  nowOpen: 'now open',
  lines: {
    guest_joined: '{name} joined',
    preferences_changed: '{name} updated their preferences',
    seat_booked: '{name} booked {date}',
    seat_left: '{name} gave up {date}',
    offer_accepted: '{name} accepted {date}',
    offer_declined: '{name} declined {date}',
    offer_expired: '{name} let the offer for {date} expire',
    guest_left: '{name} left',
    companion_added: '{name} joined as +1 of {host}',
    items_released: '{name} no longer brings {items} on {date}',
  },
};

const de: Dict = {
  lineup_published: { title: '{series}: die Einteilung ist da', body: 'Schau, welche Termine du hast.' },
  seat_offered: { title: '{series}: ein Platz ist für dich frei!', body: '{date} – bitte bis {until} bestätigen.' },
  offer_reminder: { title: '{series}: dein Platzangebot läuft bald ab', body: '{date} – bis {until} bestätigen.' },
  seat_assigned: { title: '{series}: du bist dabei', body: '{date}' },
  session_cancelled: { title: '{series}: Termin abgesagt', body: '{date} ist abgesagt.' },
  deadline_reminder: { title: '{series}: deine Wünsche fehlen noch', body: 'Bitte wähl deine Termine bis {until}.' },
  session_reminder: { title: '{series}: bis bald!', body: '{date}' },
  session_reminder_bring: { title: '{series}: bis bald!', body: '{date} – du bringst mit: {items}' },
  allocation_ready: { title: '{series}: Einteilung bereit zur Prüfung', body: 'Prüfen und veröffentlichen.' },
  offer_for_manual_guest: { title: '{series}: Platzangebot für {name}', body: '{date} – bitte bis {until} für sie/ihn antworten.' },
  organizer_message: { title: '{series}: Nachricht der Organisation', body: '{text}' },
  date_fixed: { title: '{series}: dein Termin steht fest', body: '{date} – bis dann!' },
  date_fixed_waitlist: { title: '{series}: {date} ist voll', body: 'Du bist auf der Warteliste und wirst benachrichtigt, wenn ein Platz frei wird. Deine anderen Termine sind noch offen.' },
  date_reopened: { title: '{series}: {date} ist wieder offen', body: 'Die Einteilung für diesen Termin wird später entschieden.' },
  location_changed: { title: '{series}: der Ort hat sich geändert', body: 'Öffne deine Seite, um zu sehen, wo die Party jetzt stattfindet.' },
  date_stable: { title: '{series}: {date} kann fixiert werden', body: 'Die Einteilung ändert sich nicht mehr – öffne sie, um den Termin festzulegen.' },
  test: { title: 'Party Planner', body: 'Testbenachrichtigung – es funktioniert! 🎉' },
  digestTitle: '{series}: {n} Neuigkeiten',
  more: '… und {n} weitere',
  nowOpen: 'jetzt offen',
  lines: {
    guest_joined: '{name} hat sich angemeldet',
    preferences_changed: '{name} hat die Wünsche geändert',
    seat_booked: '{name} hat {date} gebucht',
    seat_left: '{name} hat {date} freigegeben',
    offer_accepted: '{name} hat {date} angenommen',
    offer_declined: '{name} hat {date} abgelehnt',
    offer_expired: '{name} hat das Angebot für {date} verfallen lassen',
    guest_left: '{name} ist ausgetreten',
    companion_added: '{name} ist als +1 von {host} dabei',
    items_released: '{name} bringt am {date} nicht mehr mit: {items}',
  },
};

const gsw: Dict = {
  lineup_published: { title: '{series}: d Iiteilig isch da', body: 'Lueg, weli Termin du häsch.' },
  seat_offered: { title: '{series}: es isch en Platz für dich frei!', body: '{date} – bitte bis {until} bestätige.' },
  offer_reminder: { title: '{series}: dis Platzaagebot lauft bald ab', body: '{date} – bis {until} bestätige.' },
  seat_assigned: { title: '{series}: du bisch derbii', body: '{date}' },
  session_cancelled: { title: '{series}: Termin abgseit', body: '{date} isch abgseit.' },
  deadline_reminder: { title: '{series}: dini Wünsch fähled no', body: 'Bitte wähl dini Termin bis {until}.' },
  session_reminder: { title: '{series}: bis bald!', body: '{date}' },
  session_reminder_bring: { title: '{series}: bis bald!', body: '{date} – du bringsch mit: {items}' },
  allocation_ready: { title: '{series}: Iiteilig parat zum Aaluege', body: 'Prüefe und veröffentliche.' },
  offer_for_manual_guest: { title: '{series}: Platzaagebot für {name}', body: '{date} – bitte bis {until} für si/ihn antworte.' },
  organizer_message: { title: '{series}: Nachricht vo de Organisation', body: '{text}' },
  date_fixed: { title: '{series}: din Termin staht fescht', body: '{date} – bis dänn!' },
  date_fixed_waitlist: { title: '{series}: {date} isch voll', body: 'Du bisch uf de Warteliste und überchunnsch e Nachricht, wänn en Platz frei wird. Dini andere Termin sind no offe.' },
  date_reopened: { title: '{series}: {date} isch wieder offe', body: 'D Iiteilig für dä Termin wird spöter entschiede.' },
  location_changed: { title: '{series}: de Ort hät gwächslet', body: 'Mach dini Siite uf, zum gseh, wo d Party jetzt isch.' },
  date_stable: { title: '{series}: {date} cha fixiert werde', body: 'D Iiteilig änderet sich nüme – mach si uf, zum de Termin feschtlege.' },
  test: { title: 'Party Planner', body: 'Testbenachrichtigung – es funktioniert! 🎉' },
  digestTitle: '{series}: {n} Neuigkeite',
  more: '… und {n} witeri',
  nowOpen: 'jetzt offe',
  lines: {
    guest_joined: '{name} hät sich aagmäldet',
    preferences_changed: '{name} hät d Wünsch gänderet',
    seat_booked: '{name} hät {date} buechet',
    seat_left: '{name} hät {date} freigää',
    offer_accepted: '{name} hät {date} aagnoh',
    offer_declined: '{name} hät {date} abgläh',
    offer_expired: '{name} hät s Aagebot für {date} verfalle laa',
    guest_left: '{name} isch uusträte',
    companion_added: '{name} isch als +1 vo {host} derbii',
    items_released: '{name} bringt am {date} nüme mit: {items}',
  },
};

const fr: Dict = {
  lineup_published: { title: '{series} : la répartition est là', body: 'Découvre tes dates.' },
  seat_offered: { title: '{series} : une place s’est libérée pour toi !', body: '{date} – merci de confirmer d’ici {until}.' },
  offer_reminder: { title: '{series} : ton offre de place expire bientôt', body: '{date} – confirme d’ici {until}.' },
  seat_assigned: { title: '{series} : tu es inscrit·e', body: '{date}' },
  session_cancelled: { title: '{series} : date annulée', body: '{date} est annulée.' },
  deadline_reminder: { title: '{series} : il manque tes préférences', body: 'Choisis tes dates d’ici {until}.' },
  session_reminder: { title: '{series} : à bientôt !', body: '{date}' },
  session_reminder_bring: { title: '{series} : à bientôt !', body: '{date} – tu apportes : {items}' },
  allocation_ready: { title: '{series} : répartition prête à vérifier', body: 'Vérifie-la et publie-la.' },
  offer_for_manual_guest: { title: '{series} : offre de place pour {name}', body: '{date} – réponds pour cette personne d’ici {until}.' },
  organizer_message: { title: '{series} : message de l’organisation', body: '{text}' },
  date_fixed: { title: '{series} : ta date est fixée', body: '{date} – à bientôt !' },
  date_fixed_waitlist: { title: '{series} : {date} est complet', body: 'Tu es sur la liste d’attente et seras averti·e si une place se libère. Tes autres dates restent ouvertes.' },
  date_reopened: { title: '{series} : {date} est de nouveau ouvert', body: 'La répartition pour cette date sera décidée plus tard.' },
  location_changed: { title: '{series} : le lieu a changé', body: 'Ouvre ta page pour voir où se passe la fête maintenant.' },
  date_stable: { title: '{series} : {date} peut être fixé', body: 'La répartition ne changera plus – ouvre-la pour fixer cette date.' },
  test: { title: 'Party Planner', body: 'Notification de test – ça marche ! 🎉' },
  digestTitle: '{series} : {n} nouveautés',
  more: '… et {n} de plus',
  nowOpen: 'désormais ouvert',
  lines: {
    guest_joined: '{name} s’est inscrit·e',
    preferences_changed: '{name} a modifié ses préférences',
    seat_booked: '{name} a réservé {date}',
    seat_left: '{name} a libéré {date}',
    offer_accepted: '{name} a accepté {date}',
    offer_declined: '{name} a refusé {date}',
    offer_expired: '{name} a laissé expirer l’offre pour {date}',
    guest_left: '{name} est parti·e',
    companion_added: '{name} vient comme +1 de {host}',
    items_released: '{name} n’apporte plus {items} le {date}',
  },
};

const it: Dict = {
  lineup_published: { title: '{series}: la suddivisione è pronta', body: 'Guarda quali date hai.' },
  seat_offered: { title: '{series}: si è liberato un posto per te!', body: '{date} – conferma entro {until}.' },
  offer_reminder: { title: '{series}: la tua offerta di posto scade presto', body: '{date} – conferma entro {until}.' },
  seat_assigned: { title: '{series}: ci sei', body: '{date}' },
  session_cancelled: { title: '{series}: data annullata', body: '{date} è annullata.' },
  deadline_reminder: { title: '{series}: mancano le tue preferenze', body: 'Scegli le tue date entro {until}.' },
  session_reminder: { title: '{series}: a presto!', body: '{date}' },
  session_reminder_bring: { title: '{series}: a presto!', body: '{date} – porti: {items}' },
  allocation_ready: { title: '{series}: suddivisione pronta da controllare', body: 'Controllala e pubblicala.' },
  offer_for_manual_guest: { title: '{series}: offerta di posto per {name}', body: '{date} – rispondi per questa persona entro {until}.' },
  organizer_message: { title: '{series}: messaggio dall’organizzazione', body: '{text}' },
  date_fixed: { title: '{series}: la tua data è fissata', body: '{date} – a presto!' },
  date_fixed_waitlist: { title: '{series}: {date} è al completo', body: 'Sei in lista d’attesa e verrai avvisato/a se si libera un posto. Le tue altre date sono ancora aperte.' },
  date_reopened: { title: '{series}: {date} è di nuovo aperta', body: 'La suddivisione per questa data sarà decisa più tardi.' },
  location_changed: { title: '{series}: il luogo è cambiato', body: 'Apri la tua pagina per vedere dove si fa la festa ora.' },
  date_stable: { title: '{series}: {date} può essere fissata', body: 'La suddivisione non cambierà più – aprila per fissare questa data.' },
  test: { title: 'Party Planner', body: 'Notifica di prova – funziona! 🎉' },
  digestTitle: '{series}: {n} novità',
  more: '… e altre {n}',
  nowOpen: 'ora aperto',
  lines: {
    guest_joined: '{name} si è iscritto/a',
    preferences_changed: '{name} ha modificato le preferenze',
    seat_booked: '{name} ha prenotato {date}',
    seat_left: '{name} ha liberato {date}',
    offer_accepted: '{name} ha accettato {date}',
    offer_declined: '{name} ha rifiutato {date}',
    offer_expired: '{name} ha lasciato scadere l’offerta per {date}',
    guest_left: '{name} è uscito/a',
    companion_added: '{name} si è aggiunto/a come +1 di {host}',
    items_released: '{name} non porta più {items} il {date}',
  },
};

export const messages: Record<Lang, Dict> = { en, de, gsw, fr, it };
const LOCALES: Record<Lang, string> = { en: 'en-GB', de: 'de-CH', gsw: 'de-CH', fr: 'fr-CH', it: 'it-CH' };

export const asLang = (l: string | null | undefined): Lang => (l && l in messages ? (l as Lang) : 'en');

export function fill(s: string, vars: Record<string, string | number>): string {
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}

export function fmtDate(iso: string, lang: Lang): string {
  return new Intl.DateTimeFormat(LOCALES[lang], {
    timeZone: 'Europe/Zurich',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** Kinds sent right away to organizers; everything else is bundled into a digest. */
export const URGENT_ORGANIZER = new Set(['allocation_ready', 'offer_for_manual_guest', 'date_stable']);
/** Organizer kinds that are the organizer's own action and need no push. */
export const SILENT_ORGANIZER = new Set([
  'lineup_published_manual',
  'seat_assigned_manual',
  'session_cancelled_manual',
  'date_fixed_manual',
  'date_fixed_waitlist_manual',
  'date_reopened_manual',
  'location_changed_manual',
]);
