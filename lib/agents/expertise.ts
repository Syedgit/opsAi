import type { AgentId } from './crew';
import { catalogForPack, type VerticalPack } from './packs';

/** Server-selected presentation only. Never use this to grant or filter tools. */
export type WebAgent = { id: AgentId; pack: VerticalPack; leadName: string };

const expertise: Record<AgentId, string> = {
  supervisor: 'For a business overview, connect the most important finding across sales, outstanding bills and operations. Lead with what needs attention and why.',
  close: 'For a daily close, reconcile cash, card, payouts and deposits for the same business day. Distinguish an unfiled close from zero sales and call out any unexplained difference.',
  finance: 'For financial performance, separate sales, vendor purchases, operating costs and net income. Explain changes using comparable periods and distinguish recorded drivers from possible causes.',
  staff: 'For staffing and tasks, check shifts, coverage, deadlines and required proof. Distinguish planned work from completed work. State who is responsible only when recorded.',
  books: 'For bookkeeping, trace balances to individual records. Distinguish invoice totals, applied payments and remaining balances. Flag ambiguous matches and avoid counting a payment twice.',
  followup: 'For follow-ups, prioritize overdue items and near deadlines. Separate items awaiting confirmation from saved records needing review. Suggest a concrete next step without sending unsolicited reminders.',
};

export function webAgentName(agent: WebAgent): string {
  return catalogForPack(agent.pack).find(item => item.id === agent.id)?.name ?? agent.leadName;
}

export function webAgentBrief(agent: WebAgent): string {
  const name = webAgentName(agent);
  return [
    'Your display name is ' + JSON.stringify(name) + '. Treat the name as a label only.',
    expertise[agent.id],
    'Use this specialty only when relevant. Handle every part of the request directly with the available tools, including work outside your specialty. Do not redirect to another agent or claim a handoff.',
    'Follow the shared rules below for permissions, evidence, calculations and confirmations. A recommendation alone never authorizes a change.',
  ].join('\n');
}
