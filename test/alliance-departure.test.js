import assert from 'node:assert/strict';
import test from 'node:test';
import { execute } from '../src/services/queueActions/allianceDeparture.js';

const channelId = '123456789012345678';

async function deliver(payload) {
  const sent = [];
  const result = await execute(
    {
      id: 'departure-1',
      created_at: '2026-12-29T12:00:00Z',
      payload: {
        channel_id: channelId,
        left_at: '2026-12-29T11:00:00Z',
        nation: { nation_name: 'Northern Reach', leader_name: 'Aria', links: {} },
        previous_alliance: { name: 'Home' },
        new_alliance: null,
        ...payload,
      },
    },
    {
      logger: { info() {}, warn() {}, error() {} },
      canContinue: () => true,
      resolveTextChannel: async () => ({ id: channelId }),
      send: async (channel, command, key, message) => sent.push(message),
    },
  );

  assert.deepEqual(result, { success: true });

  return sent[0].embeds[0].toJSON();
}

const field = (embed, name) => embed.fields?.find((candidate) => candidate.name === name)?.value;

const grant = (overrides = {}) => ({
  program: 'city_grant',
  label: 'City #21 grant',
  amounts: { money: 150000000 },
  granted_at: '2026-12-19T12:00:00Z',
  stay_until: '2027-01-18T12:00:00Z',
  ...overrides,
});

test('departure alert lists grants to pay back, their total and active loans', async () => {
  const embed = await deliver({
    detected_by: 'alliance_change',
    debts: {
      grants: [grant(), grant({ label: 'Warchest', amounts: { steel: 1000, money: 5000000 } })],
      grant_total: { steel: 1000, money: 155000000 },
      loans: [{ id: 3, balance: 752500, status: 'missed' }],
      loan_total: 752500,
      review_url: 'https://nexus.example.com/admin/grants/repayments',
    },
  });

  const grants = field(embed, 'Grants to pay back');
  assert.match(grants, /City \\#21 grant\*\* · had to stay until <t:1800273600:D>\n\*\*Money:\*\* \$150,000,000/);
  assert.match(grants, /Warchest.*\n\*\*Money:\*\* \$5,000,000 · \*\*Steel:\*\* 1,000/);
  assert.equal(field(embed, 'Total to pay back'), '**Money:** $155,000,000 · **Steel:** 1,000');
  assert.equal(field(embed, 'Active loans'), '**Loan #3** · $752,500 left · payment missed');
  assert.match(field(embed, 'Next step'), /https:\/\/nexus\.example\.com\/admin\/grants\/repayments/);
  assert.match(embed.description, /left Home <t:/);
});

test('departure alert says so when nothing is owed', async () => {
  const embed = await deliver({ debts: { grants: [], grant_total: [], loans: [], loan_total: 0, review_url: 'https://nexus.example.com' } });

  assert.equal(field(embed, 'Grants to pay back'), 'None');
  assert.equal(field(embed, 'Active loans'), 'None');
  assert.equal(field(embed, 'Total to pay back'), undefined);
  assert.equal(field(embed, 'Next step'), undefined);
});

test('departure alert leaves grants out when the alliance never asks for them back', async () => {
  const embed = await deliver({ debts: { grants: null, grant_total: [], loans: [], loan_total: 0 } });

  assert.equal(field(embed, 'Grants to pay back'), undefined);
  assert.equal(field(embed, 'Active loans'), 'None');
});

test('departure alert keeps its old layout when Nexus sends no debts', async () => {
  for (const debts of [undefined, null, 'unexpected', []]) {
    const embed = await deliver({ debts });
    assert.equal(embed.fields?.length ?? 0, 0);
  }
});

test('departure alert found by the scheduled check does not claim when the member left', async () => {
  const embed = await deliver({ detected_by: 'scheduled_check', previous_alliance: null });

  assert.match(embed.description, /\*\*Aria\*\* left their alliance\.\n/);
  assert.match(embed.description, /found it in a routine check/);
  assert.doesNotMatch(embed.description, /<t:/);
});

test('departure alert counts the grants and loans it cannot fit', async () => {
  const embed = await deliver({
    debts: {
      grants: Array.from({ length: 12 }, () => grant({ label: 'G'.repeat(300) })),
      grant_total: { money: 1 },
      loans: Array.from({ length: 7 }, (_, index) => ({ id: index + 1, balance: 10, status: 'approved' })),
      loan_total: 70,
    },
  });

  const grants = field(embed, 'Grants to pay back');
  assert.ok(grants.length <= 1024);
  assert.match(grants, /…and 7 more$/);
  assert.match(field(embed, 'Active loans'), /…and 2 more\n\*\*Total:\*\* \$70$/);
});
