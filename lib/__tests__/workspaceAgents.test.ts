import ask from '../../api/stores/ask';
import { requireStoreAccess } from '../storeAccess';
import { answerAiChatQuestion } from '../aiChatAsk';

jest.mock('../storeAccess', () => ({ requireStoreAccess: jest.fn() }));
jest.mock('../aiChatAsk', () => ({ answerAiChatQuestion: jest.fn() }));
jest.mock('@prisma/client', () => ({
  PrismaClient: class {
    storeConfig = {
      findUnique: async () => ({ storeName: 'Demo', profileJson: null, setupJson: null }),
      update: jest.fn(),
    };
    user = { findUnique: async () => ({ plan: 'standard' }) };
  },
}));

async function request(agentId: string, role: string, question: string) {
  (requireStoreAccess as jest.Mock).mockResolvedValue({ role, user: { userId: 'demo' } });
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const req = { method: 'POST', body: { agentId, storeId: 'S002', question } };
  await ask(req as never, res as never);
  return res;
}

describe('shared web agent routing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (answerAiChatQuestion as jest.Mock).mockResolvedValue({ answer: 'Demo', agentId: 'supervisor' });
  });
  it.each(['close', 'finance', 'staff', 'followup', 'books', 'supervisor'])(
    'shares routing for %s while retaining the caller and plan',
    async (id) => {
      const q = 'Which invoices, tasks and sales need review?';
      const res = await request(id, 'MANAGER', q);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(answerAiChatQuestion).toHaveBeenCalledWith(expect.anything(), 'S002', 'Demo', q,
        expect.objectContaining({
          agentFilter: 'supervisor', channel: 'web', booksEnrolled: false,
          webAgent: { id: id === 'books' ? 'supervisor' : id, pack: 'c_store_gas', leadName: 'opsAi' },
          actor: { userId: 'demo', role: 'MANAGER', via: 'web' },
        }));
    }
  );
  it('rejects an unknown specialist before consulting the model', async () => {
    const res = await request('invented', 'OWNER', 'Show sales');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(answerAiChatQuestion).not.toHaveBeenCalled();
  });
  it('does not grant staff access through a specialist', async () => {
    const res = await request('close', 'STAFF', 'Show sales');
    expect(res.status).toHaveBeenCalledWith(403);
    expect(answerAiChatQuestion).not.toHaveBeenCalled();
  });
});
