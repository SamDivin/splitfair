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

    const idemKey = 'sf-adv-idem-expense-0001';
    const validPayload = {
      description: 'Fuel Contribution',
      payerMemberId: members[0]!.memberId,
      amountMinor: 30_000,
      split: {
        mode: 'EQUAL',
        participantMemberIds: [members[0]!.memberId, members[1]!.memberId, members[2]!.memberId],
      },
    };

    const first = await request(app)
      .post(`/api/groups/${groupId}/expenses`)
      .set('Idempotency-Key', idemKey)
      .send(validPayload);
    expect(first.status).toBe(201);

    const replay = await request(app)
      .post(`/api/groups/${groupId}/expenses`)
      .set('Idempotency-Key', idemKey)
      .send(validPayload);
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.entryId).toBe(first.body.entryId);

    const tampered = await request(app)
      .post(`/api/groups/${groupId}/expenses`)
      .set('Idempotency-Key', idemKey)
      .send({ ...validPayload, amountMinor: 90_000 });
    expect(tampered.status).toBe(422);
    expect(tampered.body.error).toBe('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');
  });

  it('blocks prototype pollution and oversized >16KB payloads', async () => {
    const { app } = await createApp({ seedDefault: false });

    const protoRes = await request(app)
      .post('/api/groups')
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', 'sf-adv-proto-0001')
      .send('{"name":"Hack","currency":"RWF","members":["A","B"],"__proto__":{"admin":true}}');
    expect(protoRes.status).toBe(400);

    const largeRes = await request(app)
      .post('/api/groups')
      .set('Idempotency-Key', 'sf-adv-large-0002')
      .send({
        name: 'X'.repeat(20_000),
        currency: 'RWF',
        members: ['Alice', 'Bob'],
      });
    expect(largeRes.status).toBe(413);
  });
});
