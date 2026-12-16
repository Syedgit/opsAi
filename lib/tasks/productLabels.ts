import type { PrismaClient } from '@prisma/client';
import { readStoredSetup } from './storeSetup';
import { TaskTemplateInputSchema } from './schedule';
import type { TaskCategory } from './schedule';
import { addDaysLocal, localDateString, localMinutesOfDay, parseHHMM } from './time';

/**
 * A dated product label, sent from the app or WhatsApp.
 * The flavor name is the product. A later sticker with the same name updates that date.
 * A name the store does not have yet is added, and a reminder is set.
 * Enjoy by, use by, expire by, best by, and sell by are the date. Prepared is not.
 * The reminder goes out at 9:00pm the night before, so the store can print the next label.
 * If that time has already passed, the reminder goes out a couple of minutes later.
 * Known 7-Clean items also carry the inspector's standard, so a missed pull shows on the score.
 */

/** 9:00pm the night before the date, when the store should update the label. */
export const LABEL_UPDATE_AT = '21:00';
const KEY_PREFIX = 'label-exp:';
const MAX_TEMPLATES_PER_STORE = 100;
const UNNAMED = 'Unnamed';

const DATE_SRC =
  String.raw`\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|tonight\b|today\b|tomorrow\b`;
const TIME_SRC = String.raw`\d{1,2}:\d{2}\s*[ap]\.?\s*m\.?|\d{1,2}\s*[ap]\.?\s*m\.?|\d{1,2}:\d{2}`;
const PHRASE_SRC = String.raw`enjoy(?:ed)?\s*-?\s*by|use[d]?\s*-?\s*by|expir(?:e|es|ed|ation|y)\s*-?\s*by|expir(?:e|es|ed|ation|y)|best\s+before|best\s*-?\s*by|sell\s*-?\s*by|discard\s*-?\s*by|throw\s+out\s+by|good\s+(?:until|thru|through)|consume\s+by|freeze\s+by|pull\s+by|code\s+dates?|prepared|prep|\bexp\b`;
const LABEL_INTENT =
  /\b(?:labels?|enjoy(?:ed)?\s*-?\s*by|use[d]?\s*-?\s*by|expir\w*|exp|best\s*-?\s*by|best\s+before|sell\s*-?\s*by|discard\s*-?\s*by|pull\s+by|consume\s+by|good\s+(?:until|thru|through)|freeze\s+by|throw\s+out\s+by|code\s+dates?)\b/i;
const BY_PHRASE =
  /\b(?:enjoy(?:ed)?\s*-?\s*by|use[d]?\s*-?\s*by|expir\w*|exp|best\s*-?\s*by|best\s+before|sell\s*-?\s*by|discard\s*-?\s*by|pull\s+by|consume\s+by|good\s+(?:until|thru|through)|freeze\s+by|throw\s+out\s+by|code\s+dates?)\b/i;
const HOLD_RE = /\((\d+)\s*(hours?|hrs?|days?)\)|\b(\d+)\s*(hours?|hrs?|days?)\b/i;
const NAME_STOP = /^(hi|hey|hello|thanks|thank you|ok|okay|yes|yeah|no|yo|help|stop|start|login|done|what)$/i;

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

export interface ParsedLabel {
  /** Flavor name on the sticker. The same name updates; a new name is a new product. */
  name: string;
  /** Same words as the flavor name. Kept so older keys still resolve. */
  printed: string;
  expiresOn: string;
  /** 24-hour clock on the Enjoy by / Use by / Expire by line, when one is printed. */
  expiresAt: string | null;
  /** Hold printed on the sticker, in hours. "3 days" is 72. */
  holdHours: number | null;
  category: TaskCategory;
  /** Shown on the reminder, such as "Dairy". */
  group: string;
  /** 7-Clean standard, only when this product is one the inspector scores. */
  standardId: string | null;
  criticality: 'critical' | 'major' | 'minor' | null;
}

export type LabelAsk =
  | { kind: 'list' }
  | { kind: 'need_date' }
  | { kind: 'past'; expiresOn: string }
  | { kind: 'save'; labels: ParsedLabel[] }
  | null;

interface GroupRule {
  re: RegExp;
  group: string;
  category: TaskCategory;
  standardId: string | null;
  criticality: 'critical' | 'major' | 'minor' | null;
}

/** More specific phrases first. Anything else is still saved, under Other. */
const GROUPS: GroupRule[] = [
  { re: /\b(slurpee|slush|fountain|bibs?)\b/i, group: 'Fountain', category: 'proprietary_beverage', standardId: null, criticality: null },
  { re: /\b(coffee|cappuccino)\b/i, group: 'Coffee', category: 'food_safety', standardId: 'FS6', criticality: 'critical' },
  { re: /\b(chil+i|condiments?|nacho|sauce|salsa|ketchup|mustard|pickles?|relish|jalapenos?|sauerkraut)\b/i, group: 'Condiment', category: 'food_safety', standardId: 'FS1', criticality: 'critical' },
  { re: /\b(cheese)\b/i, group: 'Condiment', category: 'food_safety', standardId: 'FS1', criticality: 'critical' },
  { re: /\b(hot\s*dog|buns?|bread)\b/i, group: 'Hot food', category: 'proprietary_fresh', standardId: 'PF6', criticality: 'major' },
  { re: /\b(taquitos?|roller|grill|hot\s*food)\b/i, group: 'Hot food', category: 'proprietary_fresh', standardId: 'PF5', criticality: 'critical' },
  { re: /\b(bakery|donuts?|pastr(?:y|ies)|muffins?)\b/i, group: 'Bakery', category: 'proprietary_fresh', standardId: null, criticality: null },
  { re: /\b(milk|dairy|yogurt|cream|creamer)\b/i, group: 'Dairy', category: 'food_safety', standardId: 'FS6', criticality: 'critical' },
];

const DATE_RE = new RegExp(String.raw`\b(${DATE_SRC})\b`, 'i');
const MONEY_WORD = /\b(cash|card|gas|invoice|invoices|paid|deposit|total)\b/i;
export const LABEL_DATE_UNREADABLE =
  "I can't read the date. Send this label again with the Enjoy by, Use by, or Expire by line in the photo.";

type DateRole = 'enjoy' | 'use' | 'expire' | 'best' | 'sell' | 'discard' | 'plain' | 'prepared';

const ROLE_RANK: Record<DateRole, number> = {
  enjoy: 0,
  use: 1,
  expire: 2,
  best: 3,
  sell: 4,
  discard: 5,
  plain: 6,
  prepared: 7,
};

interface DateHit {
  start: number;
  end: number;
  role: DateRole;
  expiresOn: string;
  expiresAt: string | null;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function iso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** A date with no year lands this year, or next year when that day has already passed. */
export function parseLabelDate(raw: string, today: string): string | null {
  const text = raw.trim().toLowerCase().replace(/\./g, '');
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) return iso(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (slash) {
    const month = Number(slash[1]);
    const day = Number(slash[2]);
    if (slash[3]) {
      const year = slash[3].length === 2 ? 2000 + Number(slash[3]) : Number(slash[3]);
      return iso(year, month, day);
    }
    const year = Number(today.slice(0, 4));
    const thisYear = iso(year, month, day);
    if (!thisYear) return null;
    return thisYear < today ? iso(year + 1, month, day) : thisYear;
  }
  const named = text.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/);
  const monthName = named ? (named[1].startsWith('sept') ? 'sept' : named[1].slice(0, 3)) : '';
  if (!named || MONTHS[monthName] == null) return null;
  const month = MONTHS[monthName];
  const day = Number(named[2]);
  if (named[3]) return iso(Number(named[3]), month, day);
  const year = Number(today.slice(0, 4));
  const thisYear = iso(year, month, day);
  if (!thisYear) return null;
  return thisYear < today ? iso(year + 1, month, day) : thisYear;
}

export function categorizeProduct(name: string): Pick<ParsedLabel, 'category' | 'group' | 'standardId' | 'criticality'> {
  for (const rule of GROUPS) {
    if (rule.re.test(name)) {
      return { category: rule.category, group: rule.group, standardId: rule.standardId, criticality: rule.criticality };
    }
  }
  return { category: 'other', group: 'Other', standardId: null, criticality: null };
}

function titleCase(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function formatHHMM(mins: number): string {
  const clamped = Math.max(0, Math.min(mins, 23 * 60 + 59));
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
}

function resolveWhen(raw: string, today: string): string | null {
  const word = raw.trim().toLowerCase().replace(/\./g, '');
  if (word === 'today' || word === 'tonight') return today;
  if (word === 'tomorrow') return addDaysLocal(today, 1);
  return parseLabelDate(word, today);
}

/** A sticker clock. With no am/pm, 1:00–11:59 is afternoon, which is how these labels are printed. */
function parseClock(raw: string): string | null {
  const text = raw.trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
  const match = text.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)?$/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  if (minute > 59) return null;
  const mer = match[3];
  if (mer) {
    if (hour < 1 || hour > 12) return null;
    if (mer === 'pm' && hour !== 12) hour += 12;
    if (mer === 'am' && hour === 12) hour = 0;
  } else if (match[2]) {
    if (hour > 23) return null;
    if (hour >= 1 && hour <= 11) hour += 12;
  } else {
    return null;
  }
  return formatHHMM(hour * 60 + minute);
}

function roleOf(phrase: string | undefined): DateRole {
  if (!phrase) return 'plain';
  const p = phrase.toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  if (p.startsWith('enjoy')) return 'enjoy';
  if (p.startsWith('use')) return 'use';
  if (p.startsWith('prep')) return 'prepared';
  if (p.startsWith('best')) return 'best';
  if (p.startsWith('sell')) return 'sell';
  if (/^(discard|pull|consume|freeze|throw|good)\b/.test(p)) return 'discard';
  if (p.startsWith('code') || p.startsWith('exp')) return 'expire';
  return 'plain';
}

function readHold(text: string): number | null {
  const match = text.match(HOLD_RE);
  if (!match) return null;
  const amount = Number(match[1] || match[3]);
  const unit = (match[2] || match[4] || '').toLowerCase();
  if (!amount || amount > 366) return null;
  return unit.startsWith('d') ? amount * 24 : amount;
}

function addMinutes(date: string, hhmm: string, minutes: number): { expiresOn: string; expiresAt: string } {
  const base = parseHHMM(hhmm) ?? 0;
  const total = base + minutes;
  const days = Math.floor(total / 1440);
  const mins = ((total % 1440) + 1440) % 1440;
  return { expiresOn: addDaysLocal(date, days), expiresAt: formatHHMM(mins) };
}

function phraseDateFinder(): RegExp {
  return new RegExp(
    String.raw`(?:\b(${PHRASE_SRC})\b\s*[:\-]?\s*(?:(?:on|the|date|of)\s+)?)?(\b(?:${DATE_SRC}))(?:\s*(?:at|@)\s*|\s+)?(${TIME_SRC})?`,
    'gi'
  );
}

function phraseTimeFinder(): RegExp {
  return new RegExp(String.raw`\b(${PHRASE_SRC})\b\s*[:\-]?\s*(?:(?:on|the|date|of|at)\s+)?(${TIME_SRC})`, 'gi');
}

function dateThenPhraseFinder(): RegExp {
  return new RegExp(String.raw`(\b(?:${DATE_SRC}))(?:\s*(${TIME_SRC}))?\s*(?:is\s+)?\b(${PHRASE_SRC})\b`, 'gi');
}

function pushHit(hits: DateHit[], hit: DateHit): void {
  const overlap = hits.find((row) => hit.start < row.end && row.start < hit.end);
  if (!overlap) {
    hits.push(hit);
    return;
  }
  const better = ROLE_RANK[hit.role] < ROLE_RANK[overlap.role] || (hit.role === overlap.role && hit.end - hit.start > overlap.end - overlap.start);
  if (better) {
    overlap.start = hit.start;
    overlap.end = hit.end;
    overlap.role = hit.role;
    overlap.expiresOn = hit.expiresOn;
    overlap.expiresAt = hit.expiresAt;
  }
}

function hitsIn(segment: string, today: string): DateHit[] {
  const hits: DateHit[] = [];
  for (const match of segment.matchAll(phraseDateFinder())) {
    const when = match[2];
    if (!when || match.index == null) continue;
    const expiresOn = resolveWhen(when, today);
    if (!expiresOn) continue;
    const expiresAt = match[3] ? parseClock(match[3]) : null;
    pushHit(hits, { start: match.index, end: match.index + match[0].length, role: roleOf(match[1]), expiresOn, expiresAt });
  }
  for (const match of segment.matchAll(dateThenPhraseFinder())) {
    const when = match[1];
    if (!when || match.index == null) continue;
    const expiresOn = resolveWhen(when, today);
    if (!expiresOn) continue;
    const expiresAt = match[2] ? parseClock(match[2]) : null;
    pushHit(hits, { start: match.index, end: match.index + match[0].length, role: roleOf(match[3]), expiresOn, expiresAt });
  }
  for (const match of segment.matchAll(phraseTimeFinder())) {
    if (match.index == null) continue;
    const start = match.index;
    const end = start + match[0].length;
    if (hits.some((row) => start < row.end && row.start < end)) continue;
    const expiresAt = parseClock(match[2] || '');
    if (!expiresAt) continue;
    hits.push({ start, end, role: roleOf(match[1]), expiresOn: today, expiresAt });
  }
  return hits;
}

function chooseHit(hits: DateHit[], holdHours: number | null): { expiresOn: string; expiresAt: string | null; role: DateRole } | null {
  const ranked = [...hits].sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || b.start - a.start);
  const chosen = ranked.find((hit) => hit.role !== 'prepared');
  if (chosen) return chosen;
  const prepared = ranked.find((hit) => hit.role === 'prepared');
  if (!prepared || holdHours == null) return null;
  if (holdHours < 24) {
    if (!prepared.expiresAt) return null;
    const shifted = addMinutes(prepared.expiresOn, prepared.expiresAt, holdHours * 60);
    return { role: 'enjoy', expiresOn: shifted.expiresOn, expiresAt: shifted.expiresAt };
  }
  return { role: 'enjoy', expiresOn: addDaysLocal(prepared.expiresOn, holdHours / 24), expiresAt: prepared.expiresAt };
}

function productName(segment: string, hits: DateHit[]): string {
  const chars = segment.split('');
  for (const hit of hits) {
    for (let i = hit.start; i < hit.end && i < chars.length; i++) chars[i] = ' ';
  }
  const held = segment.match(HOLD_RE);
  if (held && held.index != null) {
    for (let i = held.index; i < held.index + held[0].length && i < chars.length; i++) chars[i] = ' ';
  }
  const name = chars
    .join('')
    .replace(/\blabels?\b/gi, ' ')
    .replace(/\b(on|the|a|an|for|new|print|printed|date|by|at|what|which|show|list|is|are|please|me)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (name.length < 2 || !/[a-z]/i.test(name)) return '';
  return titleCase(name).slice(0, 60);
}

export function labelKey(slot: string, printed: string, expiresAt?: string | null): string {
  const base = `${KEY_PREFIX}${norm(slot)}|${norm(printed)}`;
  return expiresAt ? `${base}|${expiresAt}` : base;
}

export function slotOfKey(fallback: string | null | undefined): string {
  return (fallback ?? '').slice(KEY_PREFIX.length).split('|')[0]?.trim() || '';
}

export function printedOfKey(fallback: string | null | undefined): string {
  const rest = (fallback ?? '').slice(KEY_PREFIX.length);
  const parts = rest.split('|');
  return (parts[1] || parts[0] || '').trim();
}

export function clockOfKey(fallback: string | null | undefined): string | null {
  const clock = (fallback ?? '').slice(KEY_PREFIX.length).split('|')[2]?.trim() || '';
  return parseHHMM(clock) == null ? null : clock;
}

export interface StoredLabel {
  slot: string;
  printed: string;
  expiresOn: string;
}

/** "creamer 1 cold milk" is a named spot. "cold milk" is just the words on the sticker. */
export function splitLabelName(rawName: string): { slot: string | null; printed: string } {
  const name = rawName.trim();
  const placed = name.match(/^(creamer|dispenser|bottle|bib|well|machine|side)\s+#?(\d+)\b\s*(.*)$/i);
  if (placed) {
    const printed = titleCase(placed[3] || placed[1]);
    return { slot: `${titleCase(placed[1])} ${placed[2]}`, printed };
  }
  const leading = name.match(/^#?(\d+)\s+(.+)$/);
  if (leading) return { slot: `${titleCase(leading[2])} ${leading[1]}`, printed: titleCase(leading[2]) };
  const trailing = name.match(/^(.+?)\s+#?(\d+)$/);
  if (trailing) return { slot: `${titleCase(trailing[1])} ${trailing[2]}`, printed: titleCase(trailing[1]) };
  return { slot: null, printed: titleCase(name) };
}

/** The flavor name is one product. A spot number that was typed in stays part of that name. */
export function flavorOf(slot: string, printed: string): string {
  const place = norm(slot);
  const words = norm(printed);
  if (!words || place === words || place.includes(words)) return place;
  if (words.includes(place)) return words;
  return `${place} ${words}`;
}

/**
 * The name and the sticker words together are the flavor.
 * "Creamer 1" plus "Cold milk" stays "Creamer 1 Cold Milk", not a second numbered row.
 */
export function nameForPlacement(label: Pick<ParsedLabel, 'name' | 'printed'>): string {
  const name = label.name.trim();
  const printed = label.printed.trim();
  if (!printed || norm(name) === norm(printed) || norm(name).includes(norm(printed))) return name;
  if (norm(printed).includes(norm(name))) return printed;
  return `${name} ${printed}`.replace(/\s+/g, ' ');
}

/**
 * The same flavor name updates that product.
 * A different name, even in the same cooler, is a different product.
 */
export function placeLabel(
  rawName: string,
  expiresOn: string,
  existing: StoredLabel[]
): { slot: string; printed: string; mode: 'replace' | 'create' } {
  void expiresOn;
  const name = titleCase(rawName.trim());
  const key = norm(name);
  const found = existing.find((row) => flavorOf(row.slot, row.printed) === key);
  if (found) return { slot: found.slot, printed: found.printed, mode: 'replace' };
  return { slot: name, printed: name, mode: 'create' };
}

export function isLabelKey(fallback: string | null | undefined): boolean {
  return (fallback ?? '').startsWith(KEY_PREFIX);
}

/**
 * A label message, a "what's expiring" question, or neither.
 * Enjoy by, use by, expire by, best by, and sell by all count. Prepared does not,
 * unless the sticker also prints a hold and no by-date.
 * Money messages (cash, card, invoices) are left alone unless they also say a date phrase.
 */
export function interpretLabelMessage(text: string, today: string): LabelAsk {
  const raw = text.trim();
  if (raw.length < 3 || raw.length > 1500) return null;
  const asking =
    /\b(what|which|show|list|any)\b/i.test(raw) &&
    /\b(expir\w*|labels?|enjoy\s*-?\s*by|use\s*-?\s*by)\b/i.test(raw) &&
    !DATE_RE.test(raw);
  if (asking) return { kind: 'list' };
  const preparedHold = /\b(?:prepared|prep)\b/i.test(raw) && HOLD_RE.test(raw);
  const intent = LABEL_INTENT.test(raw) || preparedHold;
  if (!intent) return null;
  if (MONEY_WORD.test(raw) && !BY_PHRASE.test(raw) && !preparedHold) return null;
  const allowPlain = LABEL_INTENT.test(raw);
  const labels: ParsedLabel[] = [];
  const past: string[] = [];
  const byName = new Map<string, ParsedLabel>();
  for (const segment of raw.split(/\n+|;\s*/)) {
    const piece = segment.trim();
    if (!piece) continue;
    const hits = hitsIn(piece, today);
    const holdHours = readHold(piece);
    const chosen = chooseHit(hits, holdHours);
    if (!chosen) continue;
    if (chosen.role === 'plain' && !allowPlain) continue;
    if (chosen.expiresOn < today) {
      past.push(chosen.expiresOn);
      continue;
    }
    const rawName = productName(piece, hits) || UNNAMED;
    const name = rawName;
    const label: ParsedLabel = {
      name,
      printed: name,
      expiresOn: chosen.expiresOn,
      expiresAt: chosen.expiresAt,
      holdHours,
      ...categorizeProduct(rawName === UNNAMED ? '' : rawName),
    };
    byName.set(norm(name), label);
  }
  labels.push(...byName.values());
  if (labels.length) return { kind: 'save', labels };
  if (past.length) return { kind: 'past', expiresOn: past[0] };
  if (BY_PHRASE.test(raw) || preparedHold) return { kind: 'need_date' };
  return null;
}

function prettyDate(isoDate: string, today?: string): string {
  const parsed = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  const withYear = Boolean(today && isoDate.slice(0, 4) !== today.slice(0, 4));
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' as const } : {}),
    timeZone: 'UTC',
  });
}

function prettyTime(hhmm: string): string {
  const mins = parseHHMM(hhmm);
  if (mins == null) return hhmm;
  const hour = Math.floor(mins / 60);
  const minute = mins % 60;
  const mer = hour >= 12 ? 'pm' : 'am';
  const hour12 = hour % 12 || 12;
  return `${hour12}:${pad(minute)}${mer}`;
}

function prettyWhen(expiresOn: string, expiresAt: string | null, today?: string): string {
  const time = expiresAt ? prettyTime(expiresAt) : '';
  if (expiresOn === today) return time ? `today ${time}` : 'today';
  const day = prettyDate(expiresOn, today);
  return time ? `${day}, ${time}` : day;
}

/** Spoken expiration, such as "today at 7:33pm" or "Dec 11 at 3:38pm". */
function expiresPhrase(expiresOn: string, expiresAt: string | null, today: string): string {
  const time = expiresAt ? prettyTime(expiresAt) : '';
  if (expiresOn === today) return time ? `today at ${time}` : 'today';
  const day = prettyDate(expiresOn, today);
  return time ? `${day} at ${time}` : day;
}

export function labelTitle(name: string, when: string): string {
  const who = norm(name) === norm(UNNAMED) ? 'Date label' : name;
  return `Pull ${who} — expires ${when}`.slice(0, 120);
}

export function displayLabelName(slot: string, printed: string): string {
  const place = titleCase(slot);
  const words = titleCase(printed);
  return place.toLowerCase() === words.toLowerCase() ? place : `${place} (${words.toLowerCase()})`;
}

const LABEL_PHOTO_CHECK =
  'A replacement date label. Read the Enjoy by, Use by, or Expire by line, not the Prepared time. Pass only if a later date is clearly printed.';

function labelInstructions(label: ParsedLabel, today: string): string {
  const when = prettyWhen(label.expiresOn, label.expiresAt, today);
  const who = norm(label.name) === norm(UNNAMED) ? 'This label' : label.name;
  return `Expires ${when} (${label.group}). ${who}: pull it, print the new label, and photograph the Enjoy by, Use by, or Expire by line. That date sets the next reminder.`;
}

/** A date typed on the task reply, only when it is after today. */
export function dateInText(text: string, today: string): string | null {
  const found = text.match(DATE_RE);
  if (!found?.[1]) return null;
  const parsed = resolveWhen(found[1], today);
  return parsed && parsed > today ? parsed : null;
}

export function labelReminderPlan(
  label: { expiresOn: string; expiresAt: string | null },
  today: string,
  now: Date,
  timeZone: string
): { startTime: string; line: string } {
  void label.expiresAt;
  const night = parseHHMM(LABEL_UPDATE_AT) ?? 21 * 60;
  const remindOn = addDaysLocal(label.expiresOn, -1);
  const nowMinutes = localMinutesOfDay(now, timeZone);
  const nightPassed = remindOn < today || (remindOn === today && nowMinutes >= night);
  if (nightPassed) {
    const startTime = formatHHMM(Math.min(nowMinutes + 2, 23 * 60 + 59));
    const why = label.expiresOn === today ? 'It expires today.' : 'The 9:00pm reminder already passed.';
    return { startTime, line: `${why} Reminder at ${prettyTime(startTime)}.` };
  }
  const when = remindOn === today ? 'tonight' : prettyDate(remindOn, today);
  return { startTime: LABEL_UPDATE_AT, line: `Reminder ${when} at 9:00pm, the night before, so you can update it.` };
}

/**
 * When a saved label is due. The expiration stays on the row.
 * The ping is 9:00pm the night before. A label entered after that still pings once.
 * Null means this row is not a label.
 */
export function labelDueToday(
  template: { fallback: string | null; anchorDate: string | null; startTime: string; createdAt: Date },
  today: string,
  timeZone: string,
  hasOpenRun: boolean
): { startTime: string } | 'later' | null {
  if (!isLabelKey(template.fallback) || !template.anchorDate) return null;
  const dayBefore = addDaysLocal(template.anchorDate, -1);
  const createdDay = localDateString(template.createdAt, timeZone);
  const stored = parseHHMM(template.startTime);
  const night = parseHHMM(LABEL_UPDATE_AT) ?? 21 * 60;
  if (today === dayBefore) {
    const catchUp = createdDay === today && stored != null && stored > night;
    return { startTime: catchUp ? template.startTime : LABEL_UPDATE_AT };
  }
  if (today === template.anchorDate && !hasOpenRun) {
    return { startTime: createdDay === today ? template.startTime : LABEL_UPDATE_AT };
  }
  return 'later';
}

export interface SavedLabel {
  name: string;
  expiresOn: string;
  expiresAt: string | null;
  group: string;
  change: 'created' | 'updated' | 'same';
  reminderLine: string;
  askName: boolean;
}

export interface SaveLabelsResult {
  saved: SavedLabel[];
  skipped: string[];
  error?: string;
}

export async function saveProductLabels(
  prisma: PrismaClient,
  storeId: string,
  labels: ParsedLabel[],
  opts: { today: string; now: Date; timeZone: string; sevenEleven: boolean; replace?: boolean }
): Promise<SaveLabelsResult> {
  const existing = await prisma.taskTemplate.findMany({
    where: { storeId },
    select: { id: true, fallback: true, anchorDate: true, active: true },
  });
  const activeCount = existing.filter((row) => row.active).length;
  const saved: SavedLabel[] = [];
  const skipped: string[] = [];
  const stored: StoredLabel[] = existing.filter((row) => isLabelKey(row.fallback) && row.anchorDate).map((row) => ({
    slot: titleCase(slotOfKey(row.fallback)),
    printed: titleCase(printedOfKey(row.fallback)),
    expiresOn: row.anchorDate as string,
  }));

  if (opts.sevenEleven && labels.length > 1 && labels.some(l => l.name === UNNAMED)) {
    return { saved, skipped, error: 'Nothing saved. Include the product and container name on every line.' };
  }
  if (opts.sevenEleven && !opts.replace) {
    for (const label of labels) {
      const name = nameForPlacement(label);
      const previous = existing.find(row => row.active && isLabelKey(row.fallback) && slotOfKey(row.fallback) === norm(name));
      if (previous && (previous.anchorDate !== label.expiresOn || clockOfKey(previous.fallback) !== label.expiresAt)) {
        return { saved, skipped, error: name + ' already has a label for ' + previous.anchorDate +
          '. Nothing saved. Use a different container name, or send “replace label ' + name + ' expires ' + label.expiresOn +
          (label.expiresAt ? ' ' + prettyTime(label.expiresAt) : '') + '” after replacing the product.' };
      }
    }
  }
  for (const label of labels) {
    const placed = placeLabel(nameForPlacement(label), label.expiresOn, stored);
    const expiresAt = label.expiresAt ?? null;
    const holdHours = label.holdHours ?? null;
    const key = labelKey(placed.slot, placed.printed, expiresAt);
    const shown = displayLabelName(placed.slot, placed.printed);
    const askName = norm(shown) === norm(UNNAMED);
    const placedLabel: ParsedLabel = { ...label, name: shown, printed: titleCase(placed.printed), expiresAt, holdHours };
    const plan = labelReminderPlan(placedLabel, opts.today, opts.now, opts.timeZone);
    const row = existing.find((item) => isLabelKey(item.fallback) && slotOfKey(item.fallback) === placed.slot.toLowerCase());
    const standardId = opts.sevenEleven ? label.standardId : null;
    const criticality = standardId ? label.criticality : null;
    const when = prettyWhen(label.expiresOn, expiresAt, opts.sevenEleven ? undefined : opts.today);
    const data = {
      title: labelTitle(shown, when),
      instructions: opts.sevenEleven
        ? 'Check the printed expiry. Remove expired stock. Reply with the task number and a new product date, label photo or “removed”. Never extend the original date.'
        : labelInstructions(placedLabel, opts.today),
      category: label.category,
      standardId,
      criticality,
      fallback: key,
      shift: 'Night',
      startTime: plan.startTime,
      frequency: 'once' as const,
      anchorDate: label.expiresOn,
      evidence: 'either' as const,
      photoCheck: LABEL_PHOTO_CHECK,
      remindEveryMinutes: opts.sevenEleven ? 30 : 240,
      escalateAfterMinutes: opts.sevenEleven ? 60 : 240,
      lateAfterMinutes: opts.sevenEleven ? 60 : 180,
      active: true,
    };
    const parsed = TaskTemplateInputSchema.safeParse(data);
    if (!parsed.success) {
      skipped.push(shown);
      continue;
    }
    const remembered = stored.find((item) => item.slot.toLowerCase() === placed.slot.toLowerCase());
    if (remembered) remembered.expiresOn = label.expiresOn;
    else stored.push({ slot: titleCase(placed.slot), printed: titleCase(placed.printed), expiresOn: label.expiresOn });
    const recorded = {
      name: shown,
      expiresOn: label.expiresOn,
      expiresAt,
      group: label.group,
      reminderLine: plan.line,
      askName,
    };
    if (row) {
      const same = row.active && row.anchorDate === label.expiresOn && clockOfKey(row.fallback) === expiresAt;
      if (!same) {
        await prisma.taskTemplate.update({ where: { id: row.id }, data: parsed.data });
        if (row.anchorDate !== label.expiresOn) {
          await prisma.taskRun.updateMany({ where: { templateId: row.id, status: 'OPEN' }, data: { status: 'CANCELLED' } });
        }
      }
      saved.push({ ...recorded, change: same ? 'same' : 'updated' });
      continue;
    }
    if (activeCount + saved.filter((item) => item.change === 'created').length >= MAX_TEMPLATES_PER_STORE) {
      return { saved, skipped, error: `A business can have up to ${MAX_TEMPLATES_PER_STORE} reminders.` };
    }
    const created = await prisma.taskTemplate.create({ data: { ...parsed.data, storeId } });
    existing.push({ id: created.id, fallback: key, anchorDate: label.expiresOn, active: true });
    saved.push({ ...recorded, change: 'created' });
  }
  return { saved, skipped };
}

/** After a new label is checked, move that one container's next reminder. */
export async function renewProductLabel(
  prisma: PrismaClient,
  templateId: string,
  expiresOn: string,
  opts: { today: string; now: Date; timeZone: string; keepRunId?: string; storeId?: string; seven?: boolean }
): Promise<{ name: string; expiresOn: string } | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || expiresOn <= opts.today) return null;
  const row = await prisma.taskTemplate.findUnique({ where: { id: templateId, ...(opts.storeId ? { storeId: opts.storeId } : {}) } });
  if (!row || !isLabelKey(row.fallback)) return null;
  if (opts.seven && (!row.active || (row.anchorDate && expiresOn <= row.anchorDate))) return null;
  const slot = titleCase(slotOfKey(row.fallback));
  const printed = titleCase(printedOfKey(row.fallback));
  const grouped = categorizeProduct(`${slot} ${printed}`);
  const name = displayLabelName(slot, printed);
  const label: ParsedLabel = { name, printed, expiresOn, expiresAt: null, holdHours: null, ...grouped };
  const plan = labelReminderPlan(label, opts.today, opts.now, opts.timeZone);
  const when = prettyWhen(expiresOn, null, opts.today);
  await prisma.taskTemplate.update({
    where: { id: templateId },
    data: {
      title: labelTitle(name, when),
      instructions: opts.seven ? row.instructions : labelInstructions(label, opts.today),
      fallback: labelKey(slot, printed),
      anchorDate: expiresOn,
      startTime: plan.startTime,
      active: true,
    },
  });
  await prisma.taskRun.updateMany({
    where: { templateId, status: 'OPEN', ...(opts.keepRunId ? { id: { not: opts.keepRunId } } : {}) },
    data: { status: 'CANCELLED' },
  });
  return { name, expiresOn };
}

export interface OpenLabel {
  time?: string | null;
  name: string;
  expiresOn: string;
  group: string;
  title: string;
}

export async function listProductLabels(prisma: PrismaClient, storeId: string, today: string, includePast = false): Promise<OpenLabel[]> {
  const rows = await prisma.taskTemplate.findMany({
    where: { storeId, active: true },
    select: { title: true, fallback: true, anchorDate: true, instructions: true },
  });
  const labels: OpenLabel[] = [];
  for (const row of rows) {
    if (!isLabelKey(row.fallback) || !row.anchorDate || (!includePast && row.anchorDate < today)) continue;
    const name = displayLabelName(slotOfKey(row.fallback), printedOfKey(row.fallback));
    const group = row.instructions?.match(/\(([^)]+)\)/)?.[1] || 'Other';
    labels.push({ name, expiresOn: row.anchorDate, group, title: row.title, ...(includePast ? { time: clockOfKey(row.fallback) } : {}) });
  }
  return labels.sort((a, b) => a.expiresOn.localeCompare(b.expiresOn) || a.name.localeCompare(b.name));
}

export function describeSavedLabels(result: SaveLabelsResult, today: string): string {
  if (result.error && result.saved.length === 0) return result.error;
  if (result.saved.length === 0) return 'Send the product and the date on the label, like: hot dog buns use by 12/18.';
  const blocks = result.saved.map((label) => {
    const when = expiresPhrase(label.expiresOn, label.expiresAt, today);
    if (label.askName) return `Saved. It expires ${when}.\nWhat product is this?`;
    const verb = label.change === 'updated' ? 'Updated' : label.change === 'same' ? 'Already set' : 'Saved';
    return `${verb}. ${label.name} expires ${when}.\n${label.reminderLine}`;
  });
  return [...blocks, result.error ? result.error : ''].filter(Boolean).join('\n\n');
}

export function mightBeLabelMessage(text: string): boolean {
  if (LABEL_INTENT.test(text)) return true;
  return /\b(?:prepared|prep)\b/i.test(text) && HOLD_RE.test(text);
}

const CLAIM_COMMAND = /^(send|show|what|how|why|can|could|please|list|help|cash|card|gas|total|paid|invoice|close|deposit|remind|set|add|update|change)\b/i;

function looksLikeProductName(text: string): boolean {
  const raw = text.trim();
  if (raw.length < 2 || raw.length > 60 || raw.split(/\s+/).length > 4) return false;
  if (!/[a-z]/i.test(raw) || /[?]/.test(raw) || DATE_RE.test(raw)) return false;
  if (/\d/.test(raw) && !/^[a-z].*\d$/i.test(raw)) return false;
  if (NAME_STOP.test(raw) || MONEY_WORD.test(raw) || CLAIM_COMMAND.test(raw)) return false;
  return true;
}

export function ambiguousYear(text: string, today: string): boolean {
  const raw = text.match(DATE_RE)?.[1];
  if (!raw || /\d{4}|\/\d{1,2}\/\d{2}$/.test(raw)) return false;
  const date = parseLabelDate(raw, today);
  return !!date && date > addDaysLocal(today, 90);
}

export function checkLabelBatch(text: string, today: string, labels: ParsedLabel[]): string | null {
  const lines = text.split(/\n+|;\s*/).map(line => line.trim()).filter(line => line && !/^labels?:?$/i.test(line));
  if (lines.some(line => /(?:^|\s)(?:0?[1-9]|1[0-2]):[0-5]\d(?!\s*[ap]\.?m)(?:\s|$)/i.test(line))) {
    return 'Nothing saved. Include AM or PM with the printed time, for example 9:30 AM.';
  }
  if (lines.some(line => ambiguousYear(line, today))) return 'Nothing saved. Include the year on the printed expiry, for example 2027-01-15.';
  if (lines.length !== labels.length || lines.some(line => hitsIn(line, today).filter(h => h.role !== 'prepared').length > 1)) {
    return 'Nothing saved. Use one product and date per line, with distinct names such as Creamer 1 and Creamer 2. Check for missing or past dates.';
  }
  return null;
}

export async function answerLabelMessage(
  prisma: PrismaClient,
  storeId: string,
  text: string,
  now: Date = new Date()
): Promise<string | null> {
  const labeled = mightBeLabelMessage(text);
  if (!labeled && !looksLikeProductName(text)) return null;
  const store = await prisma.storeConfig.findUnique({
    where: { storeId },
    select: { timezone: true, setupJson: true },
  });
  const timeZone = store?.timezone?.trim() || 'America/New_York';
  const today = localDateString(now, timeZone);
  const sevenEleven = readStoredSetup(store?.setupJson)?.storeType === 'seven_eleven';
  if (!labeled) return claimUnnamedLabel(prisma, storeId, text, { today, now, timeZone, sevenEleven });
  const replace = sevenEleven && /^replace label\s+/i.test(text.trim());
  const input = replace ? text.trim().replace(/^replace label\s+/i, '') : text;
  const ask = interpretLabelMessage(input, today);
  if (!ask) return null;
  if (ask.kind === 'need_date') return LABEL_DATE_UNREADABLE;
  if (ask.kind === 'past') return `That date has passed (${prettyDate(ask.expiresOn, today)}). Send the new Enjoy by, Use by, or Expire by.`;
  if (ask.kind === 'list') {
    const labels = await listProductLabels(prisma, storeId, today, sevenEleven);
    if (sevenEleven && labels.length) return labels.map(l => (l.expiresOn < today ? 'Past date · ' : '') + l.name + ' · ' + l.expiresOn + (l.time ? ' ' + l.time : '')).join('\n');
    return describeLabelList(labels, today);
  }
  if (sevenEleven) {
    const problem = checkLabelBatch(input, today, ask.labels);
    if (problem) return problem;
  }
  const result = await saveProductLabels(prisma, storeId, ask.labels, { today, now, timeZone, sevenEleven, replace });
  if (sevenEleven && result.skipped.length) result.error = [result.error, 'Not saved: ' + result.skipped.join(', ')].filter(Boolean).join(' ');
  return describeSavedLabels(result, today);
}

async function claimUnnamedLabel(
  prisma: PrismaClient,
  storeId: string,
  text: string,
  opts: { today: string; now: Date; timeZone: string; sevenEleven: boolean }
): Promise<string | null> {
  const name = productName(text.trim(), []);
  if (!name || norm(name) === norm(UNNAMED)) return null;
  const rows = await prisma.taskTemplate.findMany({
    where: { storeId, active: true },
    select: { id: true, fallback: true, anchorDate: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  });
  const pending = rows.find((row) => isLabelKey(row.fallback) && norm(slotOfKey(row.fallback)) === norm(UNNAMED) && row.anchorDate);
  if (!pending?.anchorDate || !pending.createdAt) return null;
  if (opts.now.getTime() - pending.createdAt.getTime() > 2 * 60 * 60 * 1000) return null;
  const expiresAt = clockOfKey(pending.fallback);
  const grouped = categorizeProduct(name);
  const label: ParsedLabel = {
    name,
    printed: name,
    expiresOn: pending.anchorDate,
    expiresAt,
    holdHours: null,
    ...grouped,
  };
  const standardId = opts.sevenEleven ? grouped.standardId : null;
  const existing = rows.find((row) => isLabelKey(row.fallback) && flavorOf(slotOfKey(row.fallback), printedOfKey(row.fallback)) === norm(name));
  if (existing && existing.id !== pending.id && existing.anchorDate) {
    const moved = await saveProductLabels(prisma, storeId, [label], opts);
    await prisma.taskTemplate.update({ where: { id: pending.id }, data: { active: false } });
    await prisma.taskRun.updateMany({ where: { templateId: pending.id, status: 'OPEN' }, data: { status: 'CANCELLED' } });
    return describeSavedLabels(moved, opts.today);
  }
  const plan = labelReminderPlan(label, opts.today, opts.now, opts.timeZone);
  const when = prettyWhen(label.expiresOn, expiresAt, opts.today);
  await prisma.taskTemplate.update({
    where: { id: pending.id },
    data: {
      title: labelTitle(name, when),
      instructions: labelInstructions(label, opts.today),
      category: grouped.category,
      standardId,
      criticality: standardId ? grouped.criticality : null,
      fallback: labelKey(name, name, expiresAt),
      startTime: plan.startTime,
    },
  });
  return describeSavedLabels(
    {
      saved: [{ name, expiresOn: label.expiresOn, expiresAt, group: grouped.group, change: 'created', reminderLine: plan.line, askName: false }],
      skipped: [],
    },
    opts.today
  );
}

export function describeLabelList(labels: OpenLabel[], today: string): string {
  if (labels.length === 0) return 'No dated labels are on file. Send one like: milk use by 1/5.';
  const todayOnes = labels.filter((label) => label.expiresOn === today);
  const lines = labels.map((label) => `• ${label.group} · ${label.name} · ${prettyDate(label.expiresOn, today)}${label.expiresOn === today ? ' · today' : ''}`);
  const head = todayOnes.length ? `${todayOnes.length} expire today.` : 'Nothing expires today. These dates are still ahead.';
  return [head, ...lines].join('\n');
}
