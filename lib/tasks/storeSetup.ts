import { z } from 'zod';
import { bucketFor, STORE_FEATURES, TASK_BUCKETS, presetsForStore, type StoreFeature, type TaskBucket, type TaskPreset } from './presets';
import { TaskTemplateInputSchema, describeSchedule, type TaskTemplateInput } from './schedule';
import { parseHHMM } from './time';

/**
 * What a store tells us when it is set up: what kind of store it is, when it is open, and what its
 * shifts are. A shift check or inspection reminds once, at the middle of its shift. One marked for
 * every shift reminds at the middle of each shift. The close, the deposit, and monthly bills keep their own clock.
 * No people or phone numbers are collected here.
 */

export const STORE_TYPES = [
  'seven_eleven',
  'convenience',
  'gas_station',
  'office',
  'shipping',
  'real_estate',
  'appointments',
  'clinic',
  'barber',
  'construction',
  'handyman',
  'food_service',
  'personal',
  'other',
] as const;
export type StoreType = (typeof STORE_TYPES)[number];

export const STORE_TYPE_LABEL: Record<StoreType, string> = {
  seven_eleven: '7-Eleven',
  convenience: 'Convenience / c-store (no pumps)',
  gas_station: 'Gas station (with or without a shop)',
  office: 'Office / agency',
  shipping: 'Shipping / UPS-style',
  real_estate: 'Real estate',
  appointments: 'Salon / clinic / studio',
  clinic: 'Clinic',
  barber: 'Barber shop',
  construction: 'Construction',
  handyman: 'Handyman',
  food_service: 'Food & cafés',
  personal: 'Personal / solo',
  other: 'Other business',
};

/** How the setup screen groups types. A restaurant or gym picks Other — not a new industry card. */
export const STORE_TYPE_FAMILY: Record<StoreType, 'shop' | 'desk' | 'appointments' | 'solo' | 'other'> = {
  seven_eleven: 'shop',
  convenience: 'shop',
  gas_station: 'shop',
  office: 'desk',
  shipping: 'desk',
  real_estate: 'desk',
  appointments: 'appointments',
  clinic: 'appointments',
  barber: 'appointments',
  construction: 'other',
  handyman: 'other',
  food_service: 'shop',
  personal: 'solo',
  other: 'other',
};

export type StoreTypeFamily = (typeof STORE_TYPE_FAMILY)[StoreType];

export const STORE_FAMILY_LABEL: Record<StoreTypeFamily, string> = {
  shop: 'Gas, c-store & 7-Eleven',
  desk: 'Office, shipping & real estate',
  appointments: 'Appointments & services',
  solo: 'Just you',
  other: 'Something else',
};

export const STORE_FAMILY_BLURB: Record<StoreTypeFamily, string> = {
  shop: 'Fuel sites and convenience shops — closes, invoices, and shift checks.',
  desk: 'Teams at a desk or counter — who is in, lock-up, light follow-ups.',
  appointments: 'Booked days — salon, clinic, studio, or similar.',
  solo: 'One person running the day in WhatsApp.',
  other: 'Restaurant, gym, contractor, or anything that does not fit above.',
};

export const STORE_FAMILY_ORDER: StoreTypeFamily[] = ['shop', 'desk', 'appointments', 'solo', 'other'];

export const STORE_TYPE_BLURB: Record<StoreType, string> = {
  seven_eleven: 'Franchise. Shift checks plus 7Clean inspection tasks.',
  convenience: 'Shop without pumps. Cleaning, coffee, restock reminders.',
  gas_station: 'Pumps (and often a shop). Pump and spill-kit reminders when you sell fuel.',
  office: 'Desk team. Who is in, meetings, lock-up.',
  shipping: 'Pack-and-ship counter. Held packages, last drop-off.',
  real_estate: 'Agency. Showings, keys, lock-up.',
  appointments: 'Booked clients. Rooms, till close, light restock if you sell product.',
  clinic: 'Room readiness, supply checks and scheduling counts. Keep patient details out of OpsAI.',
  barber: 'Keep customer preferences handy, prepare chairs and follow up on rebooking.',
  construction: 'Save customer details, build estimates and turn accepted quotes into jobs.',
  handyman: 'Manage customers, quote service calls and track jobs through completion.',
  food_service: 'Prepare the counter, check stock and record closing totals.',
  personal: 'Solo plan and wrap-up in a 1:1 WhatsApp chat.',
  other: 'Start with opening and closing tasks. Customers, quotes and jobs are available in Chat.',
};

export const MAX_SHIFTS = 4;

const SHOP_TYPES: StoreType[] = ['seven_eleven', 'convenience', 'gas_station'];
/** Can optionally tick cooler / shelves / restroom / till. Desk businesses cannot. */
const OPTIONAL_FLOOR_TYPES: StoreType[] = ['appointments', 'shipping', 'other'];
const FLOOR_FEATURES: StoreFeature[] = ['cooler', 'shelves', 'restroom', 'till'];

export function defaultFeatures(storeType: StoreType): StoreFeature[] {
  if (storeType === 'appointments') return ['till', 'restroom'];
  return [];
}

/** What the owner wants this location to cover. Missing on older setups; filled from the business type. */
export type BusinessPriorities = {
  inspection: boolean;
  finances: boolean;
  emailAlerts: boolean;
  schedules: boolean;
};

export function defaultPriorities(storeType: StoreType): BusinessPriorities {
  const desk =
    storeType === 'clinic' ||
    storeType === 'office' ||
    storeType === 'shipping' ||
    storeType === 'real_estate' ||
    storeType === 'personal';
  return {
    inspection: storeType === 'seven_eleven',
    finances: !desk,
    emailAlerts: true,
    schedules: true,
  };
}

const BusinessPrioritiesSchema = z.object({
  inspection: z.boolean(),
  finances: z.boolean(),
  emailAlerts: z.boolean(),
  schedules: z.boolean(),
});

/** Which optional floor features this business type may tick in setup / Store admin. */
export function optionalFloorFeatureIds(storeType: StoreType | null | undefined): StoreFeature[] {
  if (!storeType) return [];
  if (SHOP_TYPES.includes(storeType)) return []; // shops get these automatically
  if (OPTIONAL_FLOOR_TYPES.includes(storeType)) return FLOOR_FEATURES;
  return []; // office, real_estate, personal — never cooler/till pack
}

/** Drop shop-floor features that do not belong on this business type. */
export function sanitizeFeatures(
  storeType: StoreType,
  features: StoreFeature[],
  fuel: boolean
): StoreFeature[] {
  const allowed = new Set<StoreFeature>(optionalFloorFeatureIds(storeType));
  const cleaned = features.filter((f) => {
    if (f === 'fuel') return fuel || storeType === 'gas_station';
    if (SHOP_TYPES.includes(storeType)) return false; // implied, do not store
    return allowed.has(f);
  });
  return Array.from(new Set(fuel ? [...cleaned, 'fuel' as const] : cleaned));
}

const hhmm = z
  .string()
  .trim()
  .refine((v) => parseHHMM(v) !== null, 'use a time like 06:00')
  .transform((v) => {
    const m = parseHHMM(v) as number;
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  });

export const StoreSetupSchema = z
  .object({
    storeType: z.enum(STORE_TYPES),
    open24h: z.boolean(),
    opensAt: hhmm.nullish().transform((v) => v ?? null),
    closesAt: hhmm.nullish().transform((v) => v ?? null),
    shifts: z
      .array(z.object({ name: z.string().trim().min(1, 'name each shift').max(30), start: hhmm }))
      .min(1, 'add at least one shift')
      .max(MAX_SHIFTS, `up to ${MAX_SHIFTS} shifts`),
    /** The store has fuel pumps (turns on the fuel standards). */
    fuel: z.boolean(),
    /** Extra equipment this location has. Shop types also get cooler/shelves/restroom/till automatically. */
    features: z.array(z.enum(STORE_FEATURES)).max(8).default([]),
    /** Owner switches. Omitted on older rows; the transform fills them from the business type. */
    priorities: BusinessPrioritiesSchema.optional(),
  })
  .superRefine((s, ctx) => {
    const starts = s.shifts.map((x) => x.start);
    if (new Set(starts).size !== starts.length) {
      ctx.addIssue({ code: 'custom', path: ['shifts'], message: 'two shifts start at the same time' });
    }
    if (s.open24h) return;
    const open = s.opensAt ? parseHHMM(s.opensAt) : null;
    const close = s.closesAt ? parseHHMM(s.closesAt) : null;
    if (open === null || close === null) {
      ctx.addIssue({ code: 'custom', path: ['opensAt'], message: 'say when the store opens and closes, or choose open 24 hours' });
      return;
    }
    if (close <= open) {
      ctx.addIssue({ code: 'custom', path: ['closesAt'], message: 'closing must be later than opening on the same day. For a store open past midnight choose open 24 hours' });
      return;
    }
    for (const sh of s.shifts) {
      const m = parseHHMM(sh.start) as number;
      if (m < open || m >= close) {
        ctx.addIssue({ code: 'custom', path: ['shifts'], message: `the ${sh.name} shift starts when the store is closed` });
      }
    }
  })
  .transform((s) => {
    return {
      ...s,
      features: sanitizeFeatures(s.storeType, s.features, s.fuel),
      priorities: s.priorities ?? defaultPriorities(s.storeType),
      opensAt: s.open24h ? null : s.opensAt,
      closesAt: s.open24h ? null : s.closesAt,
      shifts: [...s.shifts].sort((a, b) => (parseHHMM(a.start) as number) - (parseHHMM(b.start) as number)),
    };
  });
export type StoreSetup = z.infer<typeof StoreSetupSchema>;

/** What this location actually has, including shop-floor defaults a c-store never has to tick. */
export function featuresOn(setup: StoreSetup): Set<StoreFeature> {
  const cleaned = sanitizeFeatures(setup.storeType, setup.features ?? [], setup.fuel);
  const out = new Set<StoreFeature>(cleaned);
  if (setup.fuel) out.add('fuel');
  if (SHOP_TYPES.includes(setup.storeType)) {
    out.add('cooler');
    out.add('shelves');
    out.add('restroom');
    out.add('till');
  }
  return out;
}

/** What the setup form starts with for each kind of store. */
export function defaultSetup(storeType: StoreType): StoreSetup {
  const open24h = storeType === 'seven_eleven';
  if (open24h) {
    return {
      storeType,
      open24h: true,
      opensAt: null,
      closesAt: null,
      shifts: [
        { name: 'Morning', start: '06:00' },
        { name: 'Evening', start: '14:00' },
        { name: 'Night', start: '22:00' },
      ],
      fuel: false,
      features: defaultFeatures(storeType),
      priorities: defaultPriorities(storeType),
    };
  }
  const hours: Partial<Record<StoreType, [string, string]>> = {
    clinic: ['08:00', '17:00'],
    barber: ['09:00', '19:00'],
    construction: ['07:00', '16:00'],
    handyman: ['08:00', '17:00'],
    food_service: ['08:00', '20:00'],
  };
  const window = hours[storeType];
  const desk = window
    ? { opensAt: window[0], closesAt: window[1], shifts: [{ name: 'Day', start: window[0] }] }
    : storeType === 'office' || storeType === 'real_estate' || storeType === 'personal' || storeType === 'other'
      ? { opensAt: '09:00', closesAt: '18:00', shifts: [{ name: 'Morning', start: '09:00' }, { name: 'Afternoon', start: '13:00' }] }
      : storeType === 'shipping'
        ? { opensAt: '08:00', closesAt: '19:00', shifts: [{ name: 'Morning', start: '08:00' }, { name: 'Evening', start: '14:00' }] }
        : storeType === 'appointments'
          ? { opensAt: '09:00', closesAt: '19:00', shifts: [{ name: 'Morning', start: '09:00' }, { name: 'Evening', start: '14:00' }] }
          : { opensAt: '06:00', closesAt: '22:00', shifts: [{ name: 'Morning', start: '06:00' }, { name: 'Evening', start: '14:00' }] };
  return {
    storeType,
    open24h: false,
    opensAt: desk.opensAt,
    closesAt: desk.closesAt,
    shifts: desk.shifts,
    fuel: storeType === 'gas_station',
    features: defaultFeatures(storeType),
    priorities: defaultPriorities(storeType),
  };
}

export function storeTypeOptions() {
  return STORE_TYPES.map((id) => ({
    id,
    label: STORE_TYPE_LABEL[id],
    blurb: STORE_TYPE_BLURB[id],
    family: STORE_TYPE_FAMILY[id],
    familyLabel: STORE_FAMILY_LABEL[STORE_TYPE_FAMILY[id]],
    familyBlurb: STORE_FAMILY_BLURB[STORE_TYPE_FAMILY[id]],
    defaults: defaultSetup(id),
  }));
}

/** Category cards for onboarding: family → types in that family. */
export function storeTypeFamilyOptions() {
  return STORE_FAMILY_ORDER.map((family) => ({
    id: family,
    label: STORE_FAMILY_LABEL[family],
    blurb: STORE_FAMILY_BLURB[family],
    types: STORE_TYPES.filter((id) => STORE_TYPE_FAMILY[id] === family).map((id) => ({
      id,
      label: STORE_TYPE_LABEL[id],
      blurb: STORE_TYPE_BLURB[id],
    })),
  }));
}

/** Reads a saved setup; a damaged or missing one reads as "not set up yet". */
export function readStoredSetup(value: unknown): StoreSetup | null {
  const parsed = StoreSetupSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/* ------------------------------ placing the tasks ------------------------------ */

const DAY = 1440;
const mod = (n: number) => ((n % DAY) + DAY) % DAY;
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Which shift a starter task belongs to, and the time of day its own wording assumed. */
const SHIFT_ANCHOR: Record<string, { which: 'first' | 'second' | 'last'; base: number }> = {
  Morning: { which: 'first', base: 6 * 60 },
  'Second shift': { which: 'second', base: 14 * 60 },
  'End of shift': { which: 'last', base: 14 * 60 },
  Night: { which: 'last', base: 22 * 60 },
};

const SHIFT_ROLE: Record<string, 'first' | 'second' | 'last' | 'every'> = {
  Morning: 'first',
  'Second shift': 'second',
  'End of shift': 'last',
  Night: 'last',
  'Every shift': 'every',
};

interface ShiftSpan {
  name: string;
  from: number;
  until: number;
}

/** Each shift runs until the next one starts. The last one runs until closing, or through the night. */
function shiftSpans(setup: StoreSetup): ShiftSpan[] {
  const shifts = setup.shifts.map((s) => ({ name: s.name, from: parseHHMM(s.start) as number }));
  const close = setup.open24h ? null : parseHHMM(setup.closesAt as string);
  return shifts.map((shift, index) => {
    const next = index + 1 < shifts.length ? shifts[index + 1].from : close !== null ? close : shifts[0].from + DAY;
    const until = next <= shift.from ? next + DAY : next;
    return { name: shift.name, from: shift.from, until };
  });
}

function midpointHHMM(span: ShiftSpan): string {
  return toHHMM(mod(span.from + Math.floor((span.until - span.from) / 2)));
}

/**
 * Clock times for a shift check. "Every shift" is the middle of each shift.
 * A saved task uses the shift name from setup ("Evening"); a starter task uses Morning / Night / Every shift.
 */
export function shiftReminderTimes(setup: StoreSetup, shiftLabel: string | null | undefined): string[] | null {
  const label = shiftLabel?.trim();
  if (!label) return null;
  const spans = shiftSpans(setup);
  if (spans.length === 0) return null;
  const role = SHIFT_ROLE[label];
  if (role === 'every') return spans.map(midpointHHMM);
  if (role) {
    const index = role === 'first' ? 0 : role === 'last' ? spans.length - 1 : Math.min(1, spans.length - 1);
    return [midpointHHMM(spans[index])];
  }
  const named = spans.find((span) => span.name.toLowerCase() === label.toLowerCase());
  return named ? [midpointHHMM(named)] : null;
}

function clockLabel(hhmm: string): string {
  const mins = parseHHMM(hhmm) ?? 0;
  const hour = Math.floor(mins / 60);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(mins % 60).padStart(2, '0')}${hour >= 12 ? 'pm' : 'am'}`;
}

/** The clock the reminder actually uses, so the task list matches the shift. */
export function shiftMiddleView(
  setup: StoreSetup,
  template: { shift: string | null; category: string; frequency: string; startTime: string; endTime: string | null; repeatEveryMinutes: number | null; daysOfWeek: number[] }
): { startTime: string; endTime: null; repeatEveryMinutes: null; scheduleText: string } | null {
  if (!usesShiftMiddle(template)) return null;
  const mids = shiftReminderTimes(setup, template.shift);
  if (!mids || mids.length === 0) return null;
  const scheduleText = mids.length > 1
    ? `${mids.map(clockLabel).join(', ')}, middle of each shift`
    : describeSchedule({ ...template, startTime: mids[0], endTime: null, repeatEveryMinutes: null });
  return { startTime: mids[0], endTime: null, repeatEveryMinutes: null, scheduleText };
}

/** Inspections and shift checks. Closes, deposits, bills, and one-day reminders keep their own time. */
export function usesShiftMiddle(template: { shift: string | null; category: string; frequency: string }): boolean {
  if (!template.shift) return false;
  if (template.category === 'reports' || template.category === 'bills') return false;
  if (template.frequency === 'monthly' || template.frequency === 'interval' || template.frequency === 'once') return false;
  if (template.shift === 'Weekly' || template.shift === 'Monthly' || template.shift === 'Every 2 weeks') return false;
  return true;
}

/** Keep a task away from the minutes right after opening and right before closing. */
const EDGE = 30;

interface Placed {
  startTime: string;
  endTime: string | null;
  repeatEveryMinutes: number | null;
  shift: string | null;
  /** Middle of each shift this task reminds on. One entry when it belongs to a single shift. */
  midTimes: string[] | null;
}

function place(t: TaskTemplateInput, setup: StoreSetup): Placed {
  const start = parseHHMM(t.startTime) as number;
  const end = t.endTime ? (parseHHMM(t.endTime) as number) : null;
  const window = end !== null ? end - start : 0;
  const shifts = setup.shifts.map((s) => parseHHMM(s.start) as number);
  const open = setup.open24h ? null : (parseHHMM(setup.opensAt as string) as number);
  const close = setup.open24h ? null : (parseHHMM(setup.closesAt as string) as number);

  let newStart = start;
  let newEnd = end;
  let shiftName = t.shift;
  const midTimes: string[] | null = null;

  const anchor = t.shift ? SHIFT_ANCHOR[t.shift] : undefined;
  const mids = usesShiftMiddle(t) ? shiftReminderTimes(setup, t.shift) : null;
  if (mids && mids.length > 0) {
    const index = !anchor ? 0 : anchor.which === 'first' ? 0 : anchor.which === 'last' ? shifts.length - 1 : Math.min(1, shifts.length - 1);
    shiftName = t.shift === 'Every shift' ? 'Every shift' : setup.shifts[index].name;
    return {
      startTime: mids[0],
      endTime: null,
      repeatEveryMinutes: null,
      shift: shiftName,
      midTimes: mids,
    };
  }

  if (anchor) {
    const index = anchor.which === 'first' ? 0 : anchor.which === 'last' ? shifts.length - 1 : Math.min(1, shifts.length - 1);
    const from = shifts[index];
    // A shift lasts until the next one starts; the last one until closing (or until the first starts again).
    const until = index + 1 < shifts.length ? shifts[index + 1] : close !== null ? close : shifts[0] + DAY;
    const length = until - from;
    const offset = Math.min(mod(start - anchor.base), Math.max(0, length - EDGE));
    newStart = from + offset;
    if (end !== null) newEnd = Math.min(newStart + window, from + length);
    shiftName = setup.shifts[index].name;
  }

  // A repeating task must stay on one calendar day.
  if (newEnd !== null && newEnd >= DAY) newEnd = DAY - 5;
  newStart = mod(newStart);

  // Stay inside opening hours.
  if (open !== null && close !== null && close - open > 2 * EDGE) {
    const lo = open + EDGE;
    const hi = close - EDGE;
    newStart = Math.min(Math.max(newStart, lo), hi);
    if (newEnd !== null) newEnd = Math.min(newEnd, hi);
  }

  // Too little room left to repeat: ask once, at the start.
  if (newEnd !== null && t.repeatEveryMinutes && newEnd - newStart < t.repeatEveryMinutes) newEnd = null;

  return {
    startTime: toHHMM(newStart),
    endTime: newEnd === null ? null : toHHMM(newEnd),
    repeatEveryMinutes: newEnd === null ? null : t.repeatEveryMinutes,
    shift: shiftName,
    midTimes,
  };
}

export interface Suggestion {
  presetId: string;
  title: string;
  group: string;
  bucket: TaskBucket;
  bucketLabel: string;
  source: TaskPreset['source'];
  /** Ticked by default for this kind of store. */
  recommended: boolean;
  /** The task as it would be saved, placed to fit the store's shifts and hours. */
  template: TaskTemplateInput;
  scheduleText: string;
}

/** 7-Eleven and gas/shop keep the existing full starter ticks — those sites are known. */
const SHOP_RECOMMENDED = new Set([
  'own-daily-close', 'own-deposit', 'own-opening',
  'own-coffee-station', 'own-restroom-check', 'ic-floors', 'own-trash', 'own-restock', 'own-safe-drop', 'own-fire-safety',
  'own-fuel-islands', 'own-pump-check', 'own-spill-kit', 'own-competitor-prices',
]);

/**
 * Office, salon, realty, shipping, personal, and “other” only tick a few on day one.
 * The rest stay on the list for Store admin — we do not invent a full ops pack for businesses we have not run.
 */
const BILLS_MONTHLY = ['own-utility-bill', 'own-insurance'] as const;
const MIN_RECOMMENDED: Record<string, Set<string>> = {
  clinic: new Set(['own-clinic-rooms', 'own-clinic-supplies', 'own-clinic-book']),
  barber: new Set(['own-barber-chairs', 'own-barber-book', 'own-barber-rebook']),
  construction: new Set(['own-construction-site', 'own-construction-quotes', 'own-construction-progress']),
  handyman: new Set(['own-handyman-calls', 'own-handyman-quotes', 'own-handyman-work']),
  food_service: new Set(['own-food_service-prep', 'own-food_service-stock', 'own-food_service-close']),
  office: new Set(['own-coverage', 'own-meetings', 'own-lock-up', ...BILLS_MONTHLY]),
  shipping: new Set(['own-who-on', 'own-packages', 'own-cutoff', ...BILLS_MONTHLY]),
  real_estate: new Set(['own-showings', 'own-keys', 'own-lock-up', ...BILLS_MONTHLY]),
  appointments: new Set(['own-appointments-today', 'own-rooms-ready', 'own-confirm-tomorrow', 'own-daily-close', ...BILLS_MONTHLY]),
  personal: new Set(['own-today-plan', 'own-follow-ups', 'own-wrap-up', ...BILLS_MONTHLY]),
  other: new Set(['own-open-desk', 'own-lock-up', ...BILLS_MONTHLY]),
};

function isRecommended(preset: TaskPreset, setup: StoreSetup): boolean {
  const min = MIN_RECOMMENDED[setup.storeType];
  if (min) return min.has(preset.id);
  if (preset.id === 'own-daily-close' || preset.id === 'own-deposit') return true;
  if (preset.id === 'own-competitor-prices') return setup.fuel;
  if (setup.storeType !== 'seven_eleven') return SHOP_RECOMMENDED.has(preset.id);
  const t = preset.template;
  if (preset.requires) return preset.source === 'report' && setup.fuel;
  // The routines behind the heavily weighted 7Clean standards, not the whole list: too many tasks wear a team out.
  return preset.source === 'report' && (t.criticality === 'critical' || t.criticality === 'major');
}

/** The starter tasks that fit this store, with times placed around its shifts and hours. */
export function suggestTasks(setup: StoreSetup, presets: TaskPreset[] = presetsForStore(setup.storeType)): Suggestion[] {
  const has = featuresOn(setup);
  return presets
    .filter((p) => !p.requires || has.has(p.requires))
    .map((p) => {
      const placed = place(p.template, setup);
      const { midTimes, ...fields } = placed;
      const template = TaskTemplateInputSchema.parse({ ...p.template, ...fields });
      const scheduleText = midTimes && midTimes.length > 1
        ? `${midTimes.map(clockLabel).join(', ')}, middle of each shift`
        : describeSchedule(template);
      const bucket = bucketFor(p);
      return {
        presetId: p.id,
        title: template.title,
        group: p.group,
        bucket,
        bucketLabel: TASK_BUCKETS[bucket].label,
        source: p.source,
        recommended: isRecommended(p, setup),
        template,
        scheduleText,
      };
    });
}
