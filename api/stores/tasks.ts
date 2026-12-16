import { NIGHT_CHECK, shiftRoster } from '../../lib/tasks/sevenShift';
import { answerLabelMessage, clockOfKey, displayLabelName, isLabelKey, printedOfKey, slotOfKey } from '../../lib/tasks/productLabels';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { requireStoreAccess } from '../../lib/storeAccess';
import { downloadWhatsAppMedia } from '../../lib/whatsappMedia';
import { TaskTemplateInputSchema, describeSchedule } from '../../lib/tasks/schedule';
import { STORE_FEATURE_LABEL, TASK_BUCKETS, TASK_PRESETS, bucketFor, getPreset, inspectionApplies, presetIsOnStore, presetsForStore } from '../../lib/tasks/presets';
import { scoreRuns } from '../../lib/tasks/score';
import { addDaysLocal, isValidTimeZone, localDateString } from '../../lib/tasks/time';
import { diagnoseTaskAlertDelivery, runTaskTick, sendTaskAlertTest } from '../../lib/tasks/tick';
import { predictInspection } from '../../lib/tasks/inspection';
import { customTemplate, parseInspectorReport, presetTemplate, proposeFromReport, type ParsedReport } from '../../lib/tasks/inspectorReport';
import { extractPdfText, NotAPdfError } from '../../lib/tasks/pdfText';
import {
  StoreSetupSchema,
  readStoredSetup,
  storeTypeOptions,
  suggestTasks,
  shiftMiddleView,
  type StoreType,
} from '../../lib/tasks/storeSetup';
import { dashboardModules } from '../../lib/businessProfile';
import {
  applyStoredProfile,
  deletePictureTemplate,
  parseStoredProfile,
  saveGallonCommission,
  saveMessageSamples,
  savePictureTemplate,
  saveVendors,
} from '../../lib/understanding/profileStore';
import {
  MAX_PICTURE_FIELDS,
  PICTURE_FIELD_PURPOSES,
  PICTURE_TEMPLATE_KINDS,
  describePictureTemplate,
  pictureMapsBoard,
} from '../../lib/understanding/pictureTemplate';
import { sampleFromDailyClosePhoto } from '../../lib/understanding/closeSample';
import { sampleFromInvoicePhoto } from '../../lib/understanding/invoiceSample';
import { proposePictureMapFromPhoto } from '../../lib/understanding/proposePictureMap';
import { buildDefaultProfile } from '../../lib/understanding/profile';
import { StoreVendorsSchema, VENDOR_CATEGORIES, VENDOR_CATEGORY_LABEL } from '../../lib/understanding/vendors';
import { resolveAgentPack } from '../../lib/agents/crew';
import {
  addDashboardMember,
  addWhatsAppPerson,
  deactivateStore,
  loadStoreTeam,
  removeDashboardMember,
  removeWhatsAppPerson,
  updateWhatsAppPerson,
} from '../../lib/tasks/people';
import { logApp, logAppError, loggedHandler, serializeError } from '../../lib/requestLog';
import { sendWelcomeTemplate } from '../../lib/whatsappMessaging';
import { normalizeOwnerPhoneE164 } from '../../lib/storeOwnerOnboarding';
import {
  isSheetConnected,
  parseGoogleSheetId,
  sheetsCredentialsConfigured,
  sheetsServiceAccountEmail,
} from '../../lib/googleSheetsRows';
import { emptyGmailStatus, getGmailPublicStatus } from '../../lib/gmail/connection';
import {
  aiChatSelfEnrollAllowed,
  isBooksChatAllowed,
  readAiChatState,
  withAiChatEnrollment,
  withBooksAlignedToPlan,
} from '../../lib/aiChatAccess';
import {
  agentsBoardPayload,
  packForStoreType,
  syncAgentsBooksFromAiChat,
  withAgentPack,
  withStoreAgentsUpdate,
} from '../../lib/agents/crew';
import { channelsBoardPayload, withChannelPrefs } from '../../lib/notify/channels';
import { syncStripeSubscriptionQuantity } from '../../lib/billing/stripeActions';
import { planBoardPayload } from '../../lib/billing/plans';

const prisma = new PrismaClient();

const MAX_TEMPLATES_PER_STORE = 100;
const DAY = 24 * 60 * 60 * 1000;

const BodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('seven_labels'), text: z.string().trim().min(1).max(1500) }),
  z.object({ action: z.literal('seven_nightly'), enabled: z.boolean() }),
  z.object({ action: z.literal('create'), template: z.unknown() }),
  z.object({ action: z.literal('update'), id: z.string().min(1), template: z.unknown() }),
  z.object({ action: z.literal('delete'), id: z.string().min(1) }),
  z.object({ action: z.literal('import_presets'), presetIds: z.array(z.string().min(1)).min(1).max(50) }),
  z.object({ action: z.literal('close'), runId: z.string().min(1) }),
  // A manager accepts the photo the AI would not pass.
  z.object({ action: z.literal('approve'), runId: z.string().min(1) }),
  z.object({ action: z.literal('run_now') }),
  z.object({ action: z.literal('test_whatsapp_alert') }),
  // Store setup: shifts, hours and type. Preview shows the starter tasks placed to fit; apply saves the setup and adds the chosen ones.
  z.object({ action: z.literal('setup_preview'), setup: z.unknown() }),
  z.object({
    action: z.literal('set_gallon_commission'),
    gallonCommission: z.number().finite().positive().max(5).nullable(),
  }),
  z.object({
    action: z.literal('set_priorities'),
    priorities: z.object({
      inspection: z.boolean(),
      finances: z.boolean(),
      emailAlerts: z.boolean(),
      schedules: z.boolean(),
    }),
  }),
  z.object({
    action: z.literal('setup_apply'),
    setup: z.unknown(),
    presetIds: z.array(z.string().trim().min(1).max(60)).max(60),
    dailyReminder: z.object({
      title: z.string().trim().min(1).max(120),
      startTime: z.string(),
      evidence: z.enum(['text', 'photo', 'either']),
    }).strict().optional(),
  }),
  z.object({
    action: z.literal('save_samples'),
    dailyClose: z.string().max(2000).optional(),
    invoice: z.string().max(2000).optional(),
    dailyCloseImage: z.string().min(80).max(2_500_000).optional(),
    dailyCloseMime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']).optional(),
    invoiceImage: z.string().min(80).max(2_500_000).optional(),
    invoiceMime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']).optional(),
  }),
  z.object({
    action: z.literal('save_vendors'),
    vendors: StoreVendorsSchema,
  }),
  z.object({
    action: z.literal('save_picture_template'),
    template: z.object({
      id: z.string().trim().max(40).optional(),
      kind: z.enum(PICTURE_TEMPLATE_KINDS),
      title: z.string().max(80),
      note: z.string().max(400).optional(),
      fields: z.array(z.object({
        label: z.string().max(80).optional(),
        purpose: z.enum(PICTURE_FIELD_PURPOSES),
        note: z.string().max(120).optional(),
      })).max(MAX_PICTURE_FIELDS),
    }),
  }),
  z.object({
    action: z.literal('delete_picture_template'),
    id: z.string().trim().min(1).max(40),
  }),
  z.object({
    action: z.literal('propose_picture_template'),
    kind: z.enum(PICTURE_TEMPLATE_KINDS).optional(),
    image: z.string().min(80).max(2_500_000),
    mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']).optional(),
  }),
  // The inspector's report as base64. Preview reads it and says what it would do; apply saves the result and adds the chosen tasks.
  z.object({ action: z.literal('preview_report'), pdf: z.string().min(100).max(3_500_000) }),
  z.object({ action: z.literal('apply_report'), pdf: z.string().min(100).max(3_500_000), standardIds: z.array(z.string().trim().max(20)).max(60) }),
  z.object({
    action: z.literal('add_whatsapp_person'),
    name: z.string().max(80).optional(),
    phoneE164: z.string().min(8).max(20),
    role: z.enum(['OWNER', 'MANAGER', 'STAFF']),
  }),
  z.object({
    action: z.literal('update_whatsapp_person'),
    id: z.string().min(1),
    name: z.string().max(80).optional(),
    phoneE164: z.string().max(20).optional(),
    role: z.enum(['OWNER', 'MANAGER', 'STAFF']).optional(),
  }),
  z.object({ action: z.literal('remove_whatsapp_person'), id: z.string().min(1) }),
  z.object({
    action: z.literal('add_dashboard_member'),
    email: z.string().min(3).max(254),
    role: z.enum(['OWNER', 'MANAGER', 'STAFF']),
  }),
  z.object({ action: z.literal('remove_dashboard_member'), userId: z.string().min(1) }),
  z.object({ action: z.literal('deactivate_store') }),
  z.object({
    action: z.literal('set_google_sheet'),
    sheet: z.string().min(20).max(500),
  }),
  z.object({ action: z.literal('clear_google_sheet') }),
  z.object({ action: z.literal('set_ai_chat'), enrolled: z.boolean() }),
  z.object({
    action: z.literal('set_agents'),
    staff: z.boolean().optional(),
    books: z.boolean().optional(),
    autonomy: z.enum(['draft_only', 'auto_remind']).optional(),
    /** WhatsApp-facing assistant name from onboarding / Tools. */
    leadName: z.string().min(2).max(32).optional(),
  }),
  z.object({
    action: z.literal('set_channels'),
    emailDigestEnabled: z.boolean().optional(),
    emailDigestTo: z.string().email().nullable().optional(),
    slackEnabled: z.boolean().optional(),
    slackChannelId: z.string().max(64).nullable().optional(),
    slackTeamId: z.string().max(64).nullable().optional(),
    taskAlertsEnabled: z.boolean().optional(),
    tools: z
      .object({
        whatsapp: z.boolean().optional(),
        googleSheets: z.boolean().optional(),
        slack: z.boolean().optional(),
        email: z.boolean().optional(),
        books: z.boolean().optional(),
      })
      .optional(),
  }),
]);

/** An "every N days" task counts from a start date: the owner's, or today (store time) when they left it out. */
function withAnchor<T extends { frequency: string; anchorDate: string | null }>(t: T, today: string): T {
  return t.frequency === 'interval' && !t.anchorDate ? { ...t, anchorDate: today } : t;
}

class ReportError extends Error {}

async function readReport(pdf: string): Promise<ParsedReport> {
  let text: string;
  try {
    text = await extractPdfText(Buffer.from(pdf, 'base64'));
  } catch (error) {
    throw new ReportError(error instanceof NotAPdfError ? error.message : 'Could not read that file.');
  }
  const report = parseInspectorReport(text);
  if (!report || report.percent === null) {
    throw new ReportError('This does not look like a 7-Eleven 7Clean "Debrief Report". Nothing was changed.');
  }
  return report;
}

function wouldExceedLimit(current: number, adding: number): boolean {
  return current + adding > MAX_TEMPLATES_PER_STORE;
}

function one(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function vendorCatalog(profileJson: unknown) {
  const stored = parseStoredProfile(profileJson);
  return {
    vendors: stored.vendors,
    vendorCategories: VENDOR_CATEGORIES.map((id) => ({ id, label: VENDOR_CATEGORY_LABEL[id] })),
  };
}

function pictureMaps(profileJson: unknown, storeType?: StoreType | null) {
  const pack = resolveAgentPack(profileJson, storeType ?? null);
  return pictureMapsBoard(parseStoredProfile(profileJson).pictureTemplates, pack);
}

function templateView(t: {
  id: string; title: string; instructions: string | null; category: string; standardId: string | null; criticality: string | null;
  minValue: number | null; maxValue: number | null; unit: string | null; fallback: string | null; shift: string | null; startTime: string; endTime: string | null;
  repeatEveryMinutes: number | null; frequency: string; intervalDays: number | null; monthDays: number[]; anchorDate: string | null;
  daysOfWeek: number[]; evidence: string; photoCheck: string | null; points: number; remindEveryMinutes: number;
  escalateAfterMinutes: number | null; lateAfterMinutes: number; active: boolean;
}) {
  return { ...t, scheduleText: describeSchedule(t) };
}

/**
 * GET  /api/stores/tasks?storeId=S001                 board: setup, today's tasks, scores, starter tasks
 * GET  /api/stores/tasks?storeId=S001&view=inspection  predicted inspection result "if the inspector walked in now"
 * GET  /api/stores/tasks?storeId=S001&photo=<runId>   the proof photo of a finished task
 * POST /api/stores/tasks?storeId=S001  { action: create | update | delete | import_presets | close | approve | run_now | preview_report | apply_report }
 * Reading is for any member of the store; changing setup is for owners and managers.
 */
async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  const storeId = one(req.query.storeId);
  if (!storeId) {
    res.status(400).json({ error: 'storeId required' });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const access = await requireStoreAccess(req, res, prisma, storeId, false);
    if (!access) return;
    const canEdit = access.role === 'OWNER' || access.role === 'MANAGER';
    const canManageOwners = access.role === 'OWNER';
    const actor = { userId: access.user.userId, role: access.role };

    let store = await prisma.storeConfig.findUnique({
      where: { storeId },
      select: { storeName: true, timezone: true, setupJson: true, profileJson: true, sheetId: true },
    });
    if (!store) {
      res.status(404).json({ error: 'Store not found' });
      return;
    }
    const billingUser = await prisma.user.findUnique({
      where: { id: access.user.userId },
      select: { plan: true },
    });
    const accountPlan = planBoardPayload(billingUser?.plan);
    const planIncludesBooks = accountPlan.features.booksLookups;
    // Pro/Premium: books chat is on by plan — sync enroll so Agents/crew stay aligned.
    const alignedProfile = withBooksAlignedToPlan(store.profileJson, planIncludesBooks);
    if (alignedProfile) {
      const nextProfile = syncAgentsBooksFromAiChat(alignedProfile);
      await prisma.storeConfig.update({
        where: { storeId },
        data: { profileJson: nextProfile as object },
      });
      store = { ...store, profileJson: nextProfile as typeof store.profileJson };
    }
    const googleSheets = {
      connected: isSheetConnected(store.sheetId),
      sheetId: isSheetConnected(store.sheetId) ? store.sheetId : null,
      credentialsReady: sheetsCredentialsConfigured(),
      shareWith: sheetsServiceAccountEmail(),
    };
    const gmail = canManageOwners
      ? await getGmailPublicStatus(prisma, storeId)
      : emptyGmailStatus();
    const booksAllowed = isBooksChatAllowed(store.profileJson, planIncludesBooks);
    const aiChat = {
      ...readAiChatState(store.profileJson),
      enrolled: booksAllowed,
      selfEnroll: planIncludesBooks || aiChatSelfEnrollAllowed(),
      includedInPlan: planIncludesBooks,
      adminOnly: true,
      agentId: 'books' as const,
      agentName: 'Books',
    };
    const setup = readStoredSetup(store.setupJson);
    const agentsPayload = agentsBoardPayload(store.profileJson, setup?.storeType ?? null);
    if (planIncludesBooks && booksAllowed && agentsPayload.enabled) {
      agentsPayload.enabled = { ...agentsPayload.enabled, books: true };
    }
    const agents = {
      ...agentsPayload,
      selfEnrollBooks: planIncludesBooks || aiChatSelfEnrollAllowed(),
      planIncludesBooks,
      planIncludesAutoRemind: accountPlan.features.autoRemind,
    };
    const channels = channelsBoardPayload(store.profileJson);
    const timeZone = isValidTimeZone(store.timezone) ? store.timezone : 'America/New_York';

    if (req.method === 'GET') {
      logApp('tasks.get', { storeId, view: one(req.query.view) || 'board', photo: Boolean(one(req.query.photo)) });
      const photoRunId = one(req.query.photo);
      if (photoRunId) {
        await sendPhoto(res, storeId, photoRunId);
        return;
      }
      const now = new Date();
      if (one(req.query.view) === 'setup') {
        res.status(200).json({
          success: true, storeName: store.storeName, canEdit, canManageOwners, setup,
          storeTypes: storeTypeOptions().map((t) => ({ ...t, modules: dashboardModules(t.id, t.defaults.fuel) })),
          storeFeatures: Object.entries(STORE_FEATURE_LABEL).map(([id, label]) => ({ id, label })),
          messageSamples: parseStoredProfile(store.profileJson).messageSamples,
          gallonCommission: parseStoredProfile(store.profileJson).gallonCommission,
        ...vendorCatalog(store.profileJson),
        ...pictureMaps(store.profileJson, setup?.storeType ?? null),
        googleSheets,
        gmail,
        aiChat,
        agents,
        plan: accountPlan,
        channels,
        buckets: TASK_BUCKETS,
      });
      return;
    }
      if (one(req.query.view) === 'inspection') {
        if (!inspectionApplies(setup?.storeType ?? null)) {
          res.status(400).json({ error: 'The inspection score is for 7-Eleven stores.' });
          return;
        }
        const summary = one(req.query.summary) === '1';
        if (summary && (!canEdit || !dashboardModules(setup?.storeType ?? null, setup?.fuel, setup?.priorities).inspection)) {
          res.status(403).json({ error: 'Inspection readiness is unavailable.' });
          return;
        }
        const [templates, runs, lastReport] = await Promise.all([
          prisma.taskTemplate.findMany({ where: { storeId }, take: 200 }),
          prisma.taskRun.findMany({ where: { storeId, dueAt: { gte: new Date(now.getTime() - 14 * DAY) } }, orderBy: { dueAt: 'desc' }, take: 5000 }),
          prisma.inspectionReport.findFirst({ where: { storeId }, orderBy: { inspectedOn: 'desc' } }),
        ]);
        // A task that comes round every few days or monthly may not have run in the last two weeks: take its latest run.
        const seenRuns = new Set(runs.map((r) => r.id));
        const latestRare = await Promise.all(
          templates.filter((t) => t.active && t.frequency !== 'weekly' && (!summary || t.standardId)).map((t) => prisma.taskRun.findFirst({ where: { storeId, templateId: t.id, dueAt: { lte: now } }, orderBy: { dueAt: 'desc' } })),
        );
        for (const r of latestRare) if (r && !seenRuns.has(r.id)) runs.push(r);
        const lastFindings = Array.isArray(lastReport?.findings) ? (lastReport.findings as Array<{ standardId?: string }>) : [];
        const reportPresets = TASK_PRESETS.filter((p) => p.source === 'report' && p.template.standardId);
        const catalog = reportPresets.map((p) => ({
          standardId: p.template.standardId as string, presetId: p.id, title: p.template.title, category: p.template.category,
          criticality: p.template.criticality, points: p.template.points, requires: p.requires,
        }));
        const prediction = predictInspection(catalog, templates, runs, now, new Set(lastFindings.map((f) => f.standardId).filter((id): id is string => Boolean(id))));
        if (summary) {
          const { percent, earned, possible, atRisk, pending, notTracked, fails, autoFail } = prediction;
          const automatic = new Set(autoFail.map(f => f.standardId));
          const today = localDateString(now, timeZone);
          const since = addDaysLocal(today, -13);
          const standards = new Map(templates.filter(t => t.active && t.standardId).map(t => [t.id, t.standardId]));
          const problemDays = new Map<string, Set<string>>();
          for (const run of runs) {
            const standard = standards.get(run.templateId);
            if (!standard || !run.localDate || run.localDate < since || run.localDate > today ||
                run.status === 'CANCELLED' || run.dueAt > now) continue;
            const overdue = run.status === 'OPEN' && now.getTime() - run.dueAt.getTime() > run.lateAfterMinutes * 60000;
            if (!overdue && run.status !== 'MISSED' && !['fail', 'problem', 'fixed', 'photo_fail'].includes(run.outcome ?? '')) continue;
            const days = problemDays.get(standard) ?? new Set<string>();
            days.add(run.localDate);
            problemDays.set(standard, days);
          }
          // Compare the latest actual visit in each reported month, never the live estimate.
          const visit = lastReport?.inspectedOn;
          const previous = visit ? await prisma.inspectionReport.findFirst({
            where: { storeId, inspectedOn: { lt: new Date(Date.UTC(visit.getUTCFullYear(), visit.getUTCMonth(), 1)) } },
            orderBy: { inspectedOn: 'desc' }, select: { inspectedOn: true, percent: true },
          }) : null;
          const recurring = (f: typeof fails[number]) => f.repeat || (problemDays.get(f.standardId)?.size ?? 0) >= 2;
          const priority = (f: typeof fails[number]) => automatic.has(f.standardId) ? 0 : f.criticality === 'critical' ? 1 : recurring(f) ? 2 : 3;
          const issues = [...fails].sort((a, b) => priority(a) - priority(b) || Number(recurring(b)) - Number(recurring(a)) || b.points - a.points);
          res.status(200).json({
            today, previous: previous && { date: previous.inspectedOn, percent: previous.percent },
            storeId, percent, earned, possible, atRisk, pending: pending.length, untracked: notTracked.length,
            failures: fails.length, critical: fails.filter(f => f.criticality === 'critical').length,
            repeats: fails.filter(recurring).length, automatic: autoFail.length,
            issues: issues.slice(0, 3).map(f => ({
              title: f.title, id: f.standardId, points: f.points, reason: f.reason,
              automatic: automatic.has(f.standardId), critical: f.criticality === 'critical', repeat: recurring(f),
              days: problemDays.get(f.standardId)?.size ?? 0, lastFinding: f.lastFinding,
            })),
            last: lastReport && {
              date: lastReport.inspectedOn, percent: lastReport.percent,
              lost: lastReport.possible != null && lastReport.earned != null ? lastReport.possible - lastReport.earned : null,
            },
          });
          return;
        }
        res.status(200).json({
          success: true, storeName: store.storeName, canEdit, prediction, generatedAt: now,
          timeZone,
          templates: templates.map((t) => ({ ...templateView(t), ...(setup ? shiftMiddleView(setup, t) : null) })),
          presets: reportPresets.map((p) => ({
            presetId: p.id,
            ...p.template,
            scheduleText: describeSchedule(p.template),
          })),
          lastReport: lastReport && {
            inspectedOn: lastReport.inspectedOn, percent: lastReport.percent, cycle: lastReport.cycle, visit: lastReport.visit,
            property: lastReport.property, categories: lastReport.categories, findings: lastReport.findings,
          },
        });
        return;
      }
      const today = localDateString(now, timeZone);
      const [templates, recent, people] = await Promise.all([
        prisma.taskTemplate.findMany({ where: { storeId }, orderBy: [{ startTime: 'asc' }, { title: 'asc' }], take: 200 }),
        prisma.taskRun.findMany({ where: { storeId, dueAt: { gte: new Date(now.getTime() - 7 * DAY) } }, orderBy: { dueAt: 'asc' }, take: 3000 }),
        loadStoreTeam(prisma, storeId),
      ]);
      const seven = setup?.storeType === 'seven_eleven' && canEdit;
      const roster = seven ? await shiftRoster(prisma, storeId, timeZone).catch(() => null) : null;
      const todayRuns = recent.filter((r) => r.localDate === today || r.status === 'OPEN');
      const delivery = await diagnoseTaskAlertDelivery(prisma, storeId);
      res.status(200).json({
        success: true,
        storeName: store.storeName,
        timeZone,
        canEdit,
        canManageOwners,
        people,
        delivery,
        today,
        ...(seven ? {
          seven: {
            storeId,
            nightly: templates.find(t => t.id === 'night-labels-' + storeId && t.active)?.id ?? null,
            labels: templates.filter(t => t.active && isLabelKey(t.fallback) && t.anchorDate).map(t => ({
              name: displayLabelName(slotOfKey(t.fallback), printedOfKey(t.fallback)),
              date: t.anchorDate, time: clockOfKey(t.fallback),
            })),
          },
        } : {}),
        templates: templates.map((t) => ({ ...templateView(t), ...(setup ? shiftMiddleView(setup, t) : null) })),
        runs: todayRuns.map((r) => ({
          ...(seven ? {
            assigned: templates.find(t => t.id === r.templateId)?.shift ? roster?.at(r.dueAt).map(m => m.name) ?? [] : null,
            completedBy: roster?.completedBy(r.completedByPhone) ?? null,
          } : {}),
          id: r.id, title: r.title, category: r.category, evidence: r.evidence, points: r.points, dueAt: r.dueAt, code: r.code,
          status: r.status, completedAt: r.completedAt, evidenceType: r.evidenceType, evidenceText: r.evidenceText,
          hasPhoto: Boolean(r.evidenceMediaId), lateAfterMinutes: r.lateAfterMinutes,
          standardId: r.standardId, criticality: r.criticality, outcome: r.outcome, resultValue: r.resultValue, unit: r.unit, issueText: r.issueText, photoCheck: r.photoCheck, photoVerdict: r.photoVerdict, photoNote: r.photoNote, photoMisses: r.photoMisses, reminderCount: r.reminderCount, escalated: Boolean(r.escalatedAt),
        })),
        scoreToday: scoreRuns(recent.filter((r) => r.localDate === today), now),
        scoreWeek: scoreRuns(recent, now),
        presets: presetsForStore(setup?.storeType ?? null).map((p) => {
          const placed = setup ? suggestTasks(setup, [p])[0] : null;
          return {
            id: p.id, group: p.group, bucket: bucketFor(p), source: p.source, requires: p.requires ?? null, title: p.template.title, scheduleText: placed?.scheduleText ?? describeSchedule(p.template),
            category: p.template.category, standardId: p.template.standardId, criticality: p.template.criticality, points: p.template.points,
            alreadyOnStore: presetIsOnStore(p, templates),
          };
        }),
        features: Object.entries(STORE_FEATURE_LABEL).map(([id, label]) => ({ id, label })),
        setup,
        modules: dashboardModules(setup?.storeType ?? null, setup?.fuel, setup?.priorities),
        messageSamples: parseStoredProfile(store.profileJson).messageSamples,
        gallonCommission: parseStoredProfile(store.profileJson).gallonCommission,
        ...vendorCatalog(store.profileJson),
        ...pictureMaps(store.profileJson, setup?.storeType ?? null),
        googleSheets,
        gmail,
        aiChat,
        agents,
        plan: accountPlan,
        channels,
        buckets: TASK_BUCKETS,
      });
      return;
    }

    if (!canEdit) {
      res.status(403).json({ error: 'Only owners and managers can change tasks' });
      return;
    }
    const parsedBody = BodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Unknown or incomplete request' });
      return;
    }
    const body = parsedBody.data;
    logApp('tasks.action', { storeId, action: body.action, userId: actor.userId });

    if (body.action === 'seven_labels' || body.action === 'seven_nightly') {
      if (setup?.storeType !== 'seven_eleven') {
        res.status(403).json({ error: 'Only available for 7-Eleven stores.' });
        return;
      }
      if (body.action === 'seven_labels') {
        const message = await answerLabelMessage(prisma, storeId, body.text);
        res.status(200).json({ message: message || 'Include a product and expiry on each line.' });
        return;
      }
      const id = 'night-labels-' + storeId;
      if (body.enabled) {
        const current = await prisma.taskTemplate.findFirst({ where: { storeId, id } });
        if (!current?.active && await prisma.taskTemplate.count({ where: { storeId, active: true } }) >= MAX_TEMPLATES_PER_STORE) {
          res.status(400).json({ error: 'Reminder limit reached.' });
          return;
        }
        const task = TaskTemplateInputSchema.parse({
          title: NIGHT_CHECK, shift: 'Night', startTime: '21:00', category: 'food_safety',
          instructions: 'Check every container against its printed date. Remove expired items, report missing labels and record replacements. Reply with the task number and done after checking all stations.',
          evidence: 'text', remindEveryMinutes: 30, escalateAfterMinutes: 60, criticality: 'critical', points: 0,
        });
        await prisma.taskTemplate.upsert({ where: { id, storeId }, create: { ...task, id, storeId }, update: { active: true } });
      } else {
        await prisma.taskTemplate.updateMany({ where: { storeId, id }, data: { active: false } });
      }
      res.status(200).json({ success: true });
      return;
    }

    if (body.action === 'run_now') {
      const result = await runTaskTick(prisma, new Date(), { storeId });
      const delivery = await diagnoseTaskAlertDelivery(prisma, storeId);
      res.status(200).json({ success: true, ...result, delivery });
      return;
    }

    if (body.action === 'test_whatsapp_alert') {
      if (!canEdit) {
        res.status(403).json({ error: 'Only owners and managers can send a test alert' });
        return;
      }
      const result = await sendTaskAlertTest(prisma, storeId);
      res.status(200).json({
        success: true,
        sent: result.sent,
        welcomed: result.welcomed,
        delivery: result.delivery,
      });
      return;
    }

    if (body.action === 'setup_preview' || body.action === 'setup_apply') {
      const parsedSetup = StoreSetupSchema.safeParse(body.setup);
      if (!parsedSetup.success) {
        res.status(400).json({ error: parsedSetup.error.issues.map((i) => i.message).join('; ') });
        return;
      }
      const suggestions = suggestTasks(parsedSetup.data);
      if (body.action === 'setup_preview') {
        res.status(200).json({
          success: true,
          suggestions: suggestions.map((x) => ({
            presetId: x.presetId, title: x.title, group: x.group, bucket: x.bucket, bucketLabel: x.bucketLabel, source: x.source, recommended: x.recommended,
            scheduleText: x.scheduleText, shift: x.template.shift, standardId: x.template.standardId, criticality: x.template.criticality, points: x.template.points,
            evidence: x.template.evidence, instructions: x.template.instructions,
          })),
        });
        return;
      }
      const wanted = new Set(body.presetIds);
      const chosen = suggestions.filter((x) => wanted.has(x.presetId));
      if (chosen.length !== wanted.size) {
        res.status(400).json({ error: 'Unknown starter task for this store' });
        return;
      }
      const existing = await prisma.taskTemplate.findMany({ where: { storeId }, select: { title: true } });
      const have = new Set(existing.map((t) => t.title.toLowerCase()));
      const templates = chosen.map(x => x.template);
      if (body.dailyReminder) {
        const custom = TaskTemplateInputSchema.safeParse(body.dailyReminder);
        const hours = parsedSetup.data;
        if (!custom.success || (!hours.open24h && (custom.data.startTime < hours.opensAt! || custom.data.startTime >= hours.closesAt!))) {
          res.status(400).json({ error: 'Choose a valid reminder time during business hours.' });
          return;
        }
        if (hours.storeType === 'clinic' && custom.data.evidence !== 'text') {
          res.status(400).json({ error: 'Use a text-only reminder for clinic setup.' });
          return;
        }
        templates.push(custom.data);
      }
      const toAdd = templates.filter(template => {
        const key = template.title.toLowerCase();
        if (have.has(key)) return false;
        have.add(key);
        return true;
      });
      if (wouldExceedLimit(existing.length, toAdd.length)) {
        res.status(400).json({ error: `A store can have up to ${MAX_TEMPLATES_PER_STORE} tasks` });
        return;
      }
      const nextPack = packForStoreType(parsedSetup.data.storeType);
      const nextProfile = withAgentPack(store.profileJson, nextPack);
      await prisma.storeConfig.update({
        where: { storeId },
        data: {
          setupJson: parsedSetup.data as unknown as Prisma.InputJsonValue,
          profileJson: nextProfile as object,
        },
      });
      const today = localDateString(new Date(), timeZone);
      for (const template of toAdd) await prisma.taskTemplate.create({ data: { ...withAnchor(template, today), storeId } });
      res.status(200).json({
        success: true,
        added: toAdd.length,
        skipped: templates.length - toAdd.length,
        agents: {
          ...agentsBoardPayload(nextProfile, parsedSetup.data.storeType),
          selfEnrollBooks: planIncludesBooks || aiChatSelfEnrollAllowed(),
          planIncludesBooks,
          planIncludesAutoRemind: accountPlan.features.autoRemind,
        },
        plan: accountPlan,
      });
      return;
    }

    if (body.action === 'set_gallon_commission') {
      await saveGallonCommission(prisma, storeId, body.gallonCommission);
      res.status(200).json({ success: true, gallonCommission: body.gallonCommission });
      return;
    }

    if (body.action === 'set_priorities') {
      const current = readStoredSetup(store.setupJson);
      if (!current) {
        res.status(400).json({ error: 'Set the business type before choosing priorities.' });
        return;
      }
      const parsedSetup = StoreSetupSchema.safeParse({ ...current, priorities: body.priorities });
      if (!parsedSetup.success) {
        res.status(400).json({ error: parsedSetup.error.issues.map((i) => i.message).join('; ') });
        return;
      }
      await prisma.storeConfig.update({
        where: { storeId },
        data: { setupJson: parsedSetup.data as unknown as Prisma.InputJsonValue },
      });
      res.status(200).json({
        success: true,
        setup: parsedSetup.data,
        modules: dashboardModules(parsedSetup.data.storeType, parsedSetup.data.fuel, parsedSetup.data.priorities),
      });
      return;
    }

    if (body.action === 'save_samples') {
      let dailyClose = body.dailyClose;
      let invoice = body.invoice;
      if (body.dailyCloseImage) {
        const profile = applyStoredProfile(
          buildDefaultProfile({ storeId, storeName: store.storeName, timezone: store.timezone }),
          parseStoredProfile(store.profileJson),
        );
        const read = await sampleFromDailyClosePhoto(
          { base64: body.dailyCloseImage, mimeType: body.dailyCloseMime ?? 'image/jpeg' },
          undefined,
          [profile],
        );
        if (!read.ok) {
          res.status(400).json({ error: read.error });
          return;
        }
        dailyClose = read.text;
      }
      if (body.invoiceImage) {
        const read = await sampleFromInvoicePhoto({
          base64: body.invoiceImage,
          mimeType: body.invoiceMime ?? 'image/jpeg',
        });
        if (!read.ok) {
          res.status(400).json({ error: read.error });
          return;
        }
        invoice = read.text;
      }
      await saveMessageSamples(prisma, storeId, { dailyClose, invoice });
      res.status(200).json({
        success: true,
        dailyCloseSample: dailyClose?.trim() || undefined,
        invoiceSample: invoice?.trim() || undefined,
      });
      return;
    }

    if (body.action === 'save_vendors') {
      await saveVendors(prisma, storeId, body.vendors);
      res.status(200).json({ success: true });
      return;
    }

    if (body.action === 'save_picture_template') {
      try {
        const saved = await savePictureTemplate(prisma, storeId, body.template);
        res.status(200).json({ success: true, template: saved, summary: describePictureTemplate(saved) });
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : 'Could not save that picture map.' });
      }
      return;
    }

    if (body.action === 'delete_picture_template') {
      await deletePictureTemplate(prisma, storeId, body.id);
      res.status(200).json({ success: true });
      return;
    }

    if (body.action === 'propose_picture_template') {
      const proposed = await proposePictureMapFromPhoto(
        { base64: body.image, mimeType: body.mime ?? 'image/jpeg' },
        body.kind ?? 'daily_close',
      );
      if (!proposed.ok) {
        res.status(400).json({ error: proposed.error });
        return;
      }
      res.status(200).json({ success: true, template: proposed.template });
      return;
    }

    if (body.action === 'add_whatsapp_person') {
      const result = await addWhatsAppPerson(prisma, storeId, actor, body);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      let welcomed = false;
      const phone = normalizeOwnerPhoneE164(String(body.phoneE164 ?? ''));
      if (phone) {
        try {
          const store = await prisma.storeConfig.findUnique({ where: { storeId }, select: { storeName: true } });
          welcomed = await sendWelcomeTemplate(prisma, phone, { storeId, storeName: store?.storeName || storeId });
        } catch (error) {
          logAppError('stores.tasks.welcome', { storeId, ...serializeError(error) });
        }
      }
      res.status(200).json({ success: true, welcomed });
      return;
    }
    if (body.action === 'update_whatsapp_person') {
      const result = await updateWhatsAppPerson(prisma, storeId, actor, body);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(200).json({ success: true });
      return;
    }
    if (body.action === 'remove_whatsapp_person') {
      const result = await removeWhatsAppPerson(prisma, storeId, actor, body.id);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(200).json({ success: true });
      return;
    }
    if (body.action === 'add_dashboard_member') {
      const result = await addDashboardMember(prisma, storeId, actor, body);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(200).json({ success: true });
      return;
    }
    if (body.action === 'remove_dashboard_member') {
      const result = await removeDashboardMember(prisma, storeId, actor, body.userId);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(200).json({ success: true });
      return;
    }
    if (body.action === 'deactivate_store') {
      const result = await deactivateStore(prisma, storeId, actor);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(200).json({ success: true });
      return;
    }

    if (body.action === 'set_google_sheet') {
      if (!canEdit) {
        res.status(403).json({ error: 'Only owners or managers can connect Google Sheets' });
        return;
      }
      const sheetId = parseGoogleSheetId(body.sheet);
      if (!sheetId) {
        res.status(400).json({ error: 'Paste a Google Sheets link or spreadsheet id' });
        return;
      }
      await prisma.storeConfig.update({ where: { storeId }, data: { sheetId } });
      res.status(200).json({
        success: true,
        googleSheets: {
          connected: true,
          sheetId,
          credentialsReady: sheetsCredentialsConfigured(),
          shareWith: sheetsServiceAccountEmail(),
        },
      });
      return;
    }

    if (body.action === 'clear_google_sheet') {
      if (!canEdit) {
        res.status(403).json({ error: 'Only owners or managers can disconnect Google Sheets' });
        return;
      }
      await prisma.storeConfig.update({ where: { storeId }, data: { sheetId: 'pending_google_sheet' } });
      res.status(200).json({
        success: true,
        googleSheets: {
          connected: false,
          sheetId: null,
          credentialsReady: sheetsCredentialsConfigured(),
          shareWith: sheetsServiceAccountEmail(),
        },
      });
      return;
    }

    if (body.action === 'set_ai_chat') {
      if (access.role !== 'OWNER') {
        res.status(403).json({ error: 'Only the store owner can change Books (AI chat) enrollment' });
        return;
      }
      if (
        body.enrolled &&
        !planIncludesBooks &&
        !aiChatSelfEnrollAllowed() &&
        !readAiChatState(store.profileJson).enrolled
      ) {
        res.status(402).json({
          error: 'Books look-ups are on Pro and Premium. Open Billing to change plan.',
        });
        return;
      }
      const nextProfile = syncAgentsBooksFromAiChat(
        withAiChatEnrollment(store.profileJson, body.enrolled)
      );
      await prisma.storeConfig.update({
        where: { storeId },
        data: { profileJson: nextProfile as object },
      });
      void syncStripeSubscriptionQuantity(prisma, access.user.userId).catch(() => undefined);
      res.status(200).json({
        success: true,
        plan: accountPlan,
        aiChat: {
          ...readAiChatState(nextProfile),
          selfEnroll: planIncludesBooks || aiChatSelfEnrollAllowed(),
          includedInPlan: planIncludesBooks,
          adminOnly: true,
          agentId: 'books',
          agentName: 'Books',
        },
        agents: {
          ...agentsBoardPayload(nextProfile, setup?.storeType ?? null),
          selfEnrollBooks: planIncludesBooks || aiChatSelfEnrollAllowed(),
          planIncludesBooks,
          planIncludesAutoRemind: accountPlan.features.autoRemind,
        },
      });
      return;
    }

    if (body.action === 'set_agents') {
      if (access.role !== 'OWNER') {
        res.status(403).json({ error: 'Only the store owner can change agents' });
        return;
      }
      if (
        body.books === true &&
        !planIncludesBooks &&
        !aiChatSelfEnrollAllowed() &&
        !readAiChatState(store.profileJson).enrolled
      ) {
        res.status(402).json({
          error: 'Books look-ups are on Pro and Premium. Open Billing to change plan.',
        });
        return;
      }
      if (body.autonomy === 'auto_remind' && !accountPlan.features.autoRemind) {
        res.status(402).json({
          error: 'Follow-up auto-remind is on Premium. Open Billing to change plan.',
        });
        return;
      }
      if (
        body.staff === undefined &&
        body.books === undefined &&
        body.autonomy === undefined &&
        body.leadName === undefined
      ) {
        res.status(400).json({ error: 'Send staff, books, autonomy, and/or leadName to update' });
        return;
      }
      const nextProfile = withStoreAgentsUpdate(store.profileJson, {
        staff: body.staff,
        books: body.books,
        autonomy: body.autonomy,
        leadName: body.leadName,
      });
      await prisma.storeConfig.update({
        where: { storeId },
        data: { profileJson: nextProfile as object },
      });
      if (body.books !== undefined) {
        void syncStripeSubscriptionQuantity(prisma, access.user.userId).catch(() => undefined);
      }
      res.status(200).json({
        success: true,
        plan: accountPlan,
        agents: {
          ...agentsBoardPayload(nextProfile, setup?.storeType ?? null),
          selfEnrollBooks: planIncludesBooks || aiChatSelfEnrollAllowed(),
          planIncludesBooks,
          planIncludesAutoRemind: accountPlan.features.autoRemind,
        },
        aiChat: {
          ...readAiChatState(nextProfile),
          selfEnroll: planIncludesBooks || aiChatSelfEnrollAllowed(),
          includedInPlan: planIncludesBooks,
          adminOnly: true,
          agentId: 'books',
          agentName: 'Books',
        },
      });
      return;
    }

    if (body.action === 'set_channels') {
      if (access.role !== 'OWNER' && access.role !== 'MANAGER') {
        res.status(403).json({ error: 'Only owners and managers can change channel alerts' });
        return;
      }
      if (
        body.emailDigestEnabled === undefined &&
        body.emailDigestTo === undefined &&
        body.slackEnabled === undefined &&
        body.slackChannelId === undefined &&
        body.slackTeamId === undefined &&
        body.taskAlertsEnabled === undefined &&
        body.tools === undefined
      ) {
        res.status(400).json({ error: 'Send a tool or channel preference to update' });
        return;
      }
      if (
        body.tools?.books === true &&
        !planIncludesBooks &&
        !aiChatSelfEnrollAllowed() &&
        !readAiChatState(store.profileJson).enrolled
      ) {
        res.status(402).json({
          error: 'Books look-ups are on Pro and Premium. Open Billing to change plan.',
        });
        return;
      }
      let nextProfile = withChannelPrefs(store.profileJson, {
        emailDigest: {
          ...(body.emailDigestEnabled !== undefined ? { enabled: body.emailDigestEnabled } : {}),
          ...(body.emailDigestTo !== undefined ? { to: body.emailDigestTo } : {}),
        },
        slack: {
          ...(body.slackEnabled !== undefined ? { enabled: body.slackEnabled } : {}),
          ...(body.slackChannelId !== undefined ? { channelId: body.slackChannelId } : {}),
          ...(body.slackTeamId !== undefined ? { teamId: body.slackTeamId } : {}),
        },
        taskAlerts: body.taskAlertsEnabled !== undefined ? { enabled: body.taskAlertsEnabled } : undefined,
        tools: body.tools,
      });
      if (body.tools && typeof body.tools.books === 'boolean') {
        nextProfile = withStoreAgentsUpdate(nextProfile, { books: body.tools.books });
      }
      await prisma.storeConfig.update({
        where: { storeId },
        data: { profileJson: nextProfile as object },
      });
      if (body.tools && typeof body.tools.books === 'boolean') {
        void syncStripeSubscriptionQuantity(prisma, access.user.userId).catch(() => undefined);
      }
      res.status(200).json({
        success: true,
        plan: accountPlan,
        channels: channelsBoardPayload(nextProfile),
        agents: {
          ...agentsBoardPayload(nextProfile, setup?.storeType ?? null),
          selfEnrollBooks: planIncludesBooks || aiChatSelfEnrollAllowed(),
          planIncludesBooks,
          planIncludesAutoRemind: accountPlan.features.autoRemind,
        },
        aiChat: {
          ...readAiChatState(nextProfile),
          selfEnroll: planIncludesBooks || aiChatSelfEnrollAllowed(),
          includedInPlan: planIncludesBooks,
          adminOnly: true,
          agentId: 'books',
          agentName: 'Books',
        },
      });
      return;
    }

    if (body.action === 'close') {
      // Owner/manager clearing a row from Due: drop reminders and hide it. Does not count as a miss.
      const run = await prisma.taskRun.findFirst({
        where: { id: body.runId, storeId, status: { in: ['OPEN', 'MISSED'] } },
      });
      if (!run) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }
      await prisma.taskRun.update({ where: { id: run.id }, data: { status: 'CANCELLED' } });
      res.status(200).json({ success: true });
      return;
    }

    if (body.action === 'approve') {
      const run = await prisma.taskRun.findFirst({ where: { id: body.runId, storeId, status: 'OPEN' } });
      if (!run || !run.evidenceMediaId) {
        res.status(404).json({ error: 'No open task with a photo to accept' });
        return;
      }
      await prisma.taskRun.update({
        where: { id: run.id },
        data: { status: 'DONE', completedAt: new Date(), completedByPhone: run.completedByPhone, outcome: 'fixed', photoVerdict: 'approved', evidenceType: 'photo' },
      });
      res.status(200).json({ success: true });
      return;
    }

    if (body.action === 'delete') {
      const found = await prisma.taskTemplate.findFirst({ where: { id: body.id, storeId } });
      if (!found) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }
      await prisma.taskTemplate.delete({ where: { id: found.id } });
      res.status(200).json({ success: true });
      return;
    }

    if (body.action === 'preview_report' || body.action === 'apply_report') {
      if (!inspectionApplies(readStoredSetup(store.setupJson)?.storeType ?? null)) {
        res.status(400).json({ error: 'The inspector report import is for 7-Eleven stores.' });
        return;
      }
      let report: ParsedReport;
      try {
        report = await readReport(body.pdf);
      } catch (error) {
        if (error instanceof ReportError) {
          res.status(422).json({ error: error.message });
          return;
        }
        throw error;
      }
      const existing = await prisma.taskTemplate.findMany({ where: { storeId }, select: { standardId: true, active: true } });
      const proposals = proposeFromReport(report, TASK_PRESETS, existing);
      const inspectedOn = report.inspectedOn ? new Date(`${report.inspectedOn}T00:00:00Z`) : null;
      const alreadySaved = inspectedOn
        ? Boolean(await prisma.inspectionReport.findFirst({ where: { storeId, inspectedOn, percent: report.percent as number }, select: { id: true } }))
        : false;

      if (body.action === 'preview_report') {
        res.status(200).json({
          success: true,
          alreadySaved,
          report: {
            property: report.property, inspectedOn: report.inspectedOn, cycle: report.cycle, visit: report.visit, percent: report.percent,
            earned: report.earned, possible: report.possible, categories: report.categories, hasFuelPumps: report.hasFuelPumps,
          },
          proposals,
        });
        return;
      }

      const chosen = new Set(body.standardIds.map((id) => id.toUpperCase()));
      const toAdd = proposals.filter((p) => (p.kind === 'add' || p.kind === 'custom') && chosen.has(p.standardId));
      if (wouldExceedLimit(await prisma.taskTemplate.count({ where: { storeId } }), toAdd.length)) {
        res.status(400).json({ error: `A store can have up to ${MAX_TEMPLATES_PER_STORE} tasks` });
        return;
      }
      let added = 0;
      for (const proposal of toAdd) {
        const finding = report.findings.find((f) => f.standardId === proposal.standardId);
        if (!finding) continue;
        const preset = proposal.kind === 'add' && proposal.presetId ? getPreset(proposal.presetId) : undefined;
        const template = preset ? presetTemplate(preset, finding, report.inspectedOn) : customTemplate(finding, report.inspectedOn);
        await prisma.taskTemplate.create({ data: { ...withAnchor(template, localDateString(new Date(), timeZone)), storeId } });
        added += 1;
      }
      let saved = false;
      if (!alreadySaved) {
        try {
          await prisma.inspectionReport.create({
            data: {
              storeId,
              inspectedOn: inspectedOn ?? new Date(`${localDateString(new Date(), timeZone)}T00:00:00Z`),
              cycle: report.cycle, visit: report.visit, percent: report.percent as number, earned: report.earned, possible: report.possible,
              property: report.property,
              categories: report.categories.map((c) => ({ label: c.label, earned: c.earned, possible: c.possible })),
              findings: report.findings.map((f) => ({ standardId: f.standardId, question: f.question, criticality: f.criticality, points: f.points, comment: f.comment, details: f.details, repeat: f.repeat })),
            },
          });
          saved = true;
        } catch (error) {
          // Two people importing the same report at once: the second finds it already there.
          if (!(error instanceof Error && 'code' in error && (error as { code?: string }).code === 'P2002')) throw error;
        }
      }
      res.status(200).json({ success: true, added, saved });
      return;
    }

    const count = await prisma.taskTemplate.count({ where: { storeId } });

    if (body.action === 'import_presets') {
      const presets = body.presetIds.map(getPreset);
      if (presets.some((p) => !p)) {
        res.status(400).json({ error: 'Unknown starter task' });
        return;
      }
      if (count + presets.length > MAX_TEMPLATES_PER_STORE) {
        res.status(400).json({ error: `A store can have up to ${MAX_TEMPLATES_PER_STORE} tasks` });
        return;
      }
      const existingRows = await prisma.taskTemplate.findMany({ where: { storeId }, select: { title: true, standardId: true } });
      let added = 0;
      for (const preset of presets) {
        const found = preset as NonNullable<typeof preset>;
        if (presetIsOnStore(found, existingRows)) continue;
        const placed = setup ? suggestTasks(setup, [found])[0] : null;
        const t = placed?.template ?? found.template;
        await prisma.taskTemplate.create({ data: { ...withAnchor(t, localDateString(new Date(), timeZone)), storeId } });
        existingRows.push({ title: t.title, standardId: t.standardId ?? null });
        added += 1;
      }
      res.status(200).json({ success: true, added, skipped: presets.length - added });
      return;
    }

    const parsedTemplate = TaskTemplateInputSchema.safeParse(body.template);
    if (!parsedTemplate.success) {
      res.status(400).json({ error: parsedTemplate.error.issues.map((i) => i.message).join('; ') });
      return;
    }

    if (body.action === 'create') {
      if (count >= MAX_TEMPLATES_PER_STORE) {
        res.status(400).json({ error: `A store can have up to ${MAX_TEMPLATES_PER_STORE} tasks` });
        return;
      }
      const created = await prisma.taskTemplate.create({ data: { ...withAnchor(parsedTemplate.data, localDateString(new Date(), timeZone)), storeId } });
      res.status(201).json({ success: true, id: created.id });
      return;
    }

    const found = await prisma.taskTemplate.findFirst({ where: { id: body.id, storeId } });
    if (!found) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    await prisma.taskTemplate.update({ where: { id: found.id }, data: withAnchor(parsedTemplate.data, localDateString(new Date(), timeZone)) });
    res.status(200).json({ success: true });
  } catch (error) {
    logAppError('stores.tasks', serializeError(error));
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

export default loggedHandler('stores.tasks', handler);

/** Proof photos live at WhatsApp, which keeps them for about 30 days. */
async function sendPhoto(res: VercelResponse, storeId: string, runId: string): Promise<void> {
  const run = await prisma.taskRun.findFirst({ where: { id: runId, storeId }, select: { evidenceMediaId: true } });
  if (!run?.evidenceMediaId) {
    res.status(404).json({ error: 'No photo for this task' });
    return;
  }
  try {
    const media = await downloadWhatsAppMedia(run.evidenceMediaId);
    if (!/^image\/(jpeg|png|webp|gif)$/i.test(media.mimeType)) {
      res.status(415).json({ error: 'Not an image' });
      return;
    }
    res.setHeader('Content-Type', media.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.status(200).send(media.buffer);
  } catch {
    res.status(404).json({ error: 'The photo is no longer available from WhatsApp' });
  }
}
