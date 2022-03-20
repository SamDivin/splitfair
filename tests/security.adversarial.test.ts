import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';

describe('SplitFair Adversarial API Security Suite', () => {
  it('rejects floating-point currency amounts and unbalanced percentage basis points', async () => {
    const { app } = await createApp({ seedDefault: true });
    const groupsRes = await request(app).get('/api/groups');
    const groupId = groupsRes.body.groups[0].groupId as string;
    const auditRes = await request(app).get(`/api/groups/${groupId}/audit`);
    const members = auditRes.body.audit.memberBalances as { memberId: string }[];

    // Floating point amount (19.99 instead of integer minor units)
    const floatRes = await request(app)
      .post(`/api/groups/${groupId}/expenses`)
      .set('Idempotency-Key', 'sf-adv-float-attempt-0001')
      .send({
        description: 'Float Injection',
        payerMemberId: members[0]!.memberId,
        amountMinor: 19.99,
        split: {
          mode: 'EQUAL',
          participantMemberIds: members.map((m) => m.memberId),
        },
      });
    expect(floatRes.status).toBe(400);
    expect(floatRes.body.issues).toContain('ERR_INTEGER_MINOR_REQUIRED');

    // Basis points summing to 9,999 instead of 10,000
    const badBpsRes = await request(app)
      .post(`/api/groups/${groupId}/expenses`)
      .set('Idempotency-Key', 'sf-adv-bps-attempt-0002')
      .send({
        description: 'Unbalanced Percentages',
        payerMemberId: members[0]!.memberId,
        amountMinor: 50_000,
        split: {
          mode: 'PERCENT_BPS',
          shares: [
            { memberId: members[0]!.memberId, basisPoints: 5000 },
            { memberId: members[1]!.memberId, basisPoints: 4999 },
          ],
        },
      });
    expect(badBpsRes.status).toBe(400);
    expect(badBpsRes.body.issues).toContain('ERR_BPS_SUM_MUST_EQUAL_10000');
  });

  it('enforces Idempotency-Key receipts and returns HTTP 422 on payload mismatch', async () => {
    const { app } = await createApp({ seedDefault: true });
    const groupsRes = await request(app).get('/api/groups');
    const groupId = groupsRes.body.groups[0].groupId as string;
    const auditRes = await request(app).get(`/api/groups/${groupId}/audit`);
    const members = auditRes.body.audit.memberBalances as { memberId: string }[];
