import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveAcceptanceCycle,
  buildAcceptancePeriods,
  summarizeAcceptances,
  isCollectionOverdue,
  listOverdueCollections,
  validateAcceptanceInvoiceRequest,
  invoiceUiStatus,
  acceptancePlanMatches,
} from './acceptancePeriods.js';

describe('resolveAcceptanceCycle', () => {
  it('maps settlement methods to cycles', () => {
    assert.equal(resolveAcceptanceCycle('月付'), 'month');
    assert.equal(resolveAcceptanceCycle('月结'), 'month');
    assert.equal(resolveAcceptanceCycle('月度'), 'month');
    assert.equal(resolveAcceptanceCycle('季付'), 'quarter');
    assert.equal(resolveAcceptanceCycle('季度'), 'quarter');
    assert.equal(resolveAcceptanceCycle('半年付'), 'half');
    assert.equal(resolveAcceptanceCycle('年付'), 'year');
    assert.equal(resolveAcceptanceCycle('年度'), 'year');
    assert.equal(resolveAcceptanceCycle('结束后支付'), 'once');
    assert.equal(resolveAcceptanceCycle('里程碑付款'), 'once');
    assert.equal(resolveAcceptanceCycle(''), 'once');
    assert.equal(resolveAcceptanceCycle(undefined), 'once');
  });
});

describe('buildAcceptancePeriods', () => {
  it('keeps one contract year as a single period', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2026-08-20', endDate: '2027-08-19', paymentMethod: '年付', contractAmount: 120000,
    });
    assert.deepEqual(rows, [
      { seq: 1, period_label: '第1期', period_start: '2026-08-20', period_end: '2027-08-19', planned_amount: 120000 },
    ]);
  });

  it('clips the last partial year to the project end', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2026-08-20', endDate: '2028-03-01', paymentMethod: '年付', contractAmount: 0,
    });
    assert.deepEqual(rows.map((r) => [r.period_label, r.period_start, r.period_end]), [
      ['第1期', '2026-08-20', '2027-08-19'],
      ['第2期', '2027-08-20', '2028-03-01'],
    ]);
  });

  it('splits one contract year of quarterly payment into four periods', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2026-12-11', endDate: '2027-12-10', paymentMethod: '季度付款', contractAmount: 0,
    });
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((r) => [r.period_start, r.period_end]), [
      ['2026-12-11', '2027-03-10'],
      ['2027-03-11', '2027-06-10'],
      ['2027-06-11', '2027-09-10'],
      ['2027-09-11', '2027-12-10'],
    ]);
  });

  it('rolls quarters forward from the start day', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2026-08-20', endDate: '2027-05-19', paymentMethod: '季付', contractAmount: 0,
    });
    assert.deepEqual(rows.map((r) => [r.period_label, r.period_start, r.period_end]), [
      ['第1期', '2026-08-20', '2026-11-19'],
      ['第2期', '2026-11-20', '2027-02-19'],
      ['第3期', '2027-02-20', '2027-05-19'],
    ]);
  });

  it('rolls half years forward from the start day', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2026-08-20', endDate: '2027-08-19', paymentMethod: '半年付', contractAmount: 0,
    });
    assert.deepEqual(rows.map((r) => [r.period_label, r.period_start, r.period_end]), [
      ['第1期', '2026-08-20', '2027-02-19'],
      ['第2期', '2027-02-20', '2027-08-19'],
    ]);
  });

  it('rolls months forward and clamps a missing day', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2026-01-31', endDate: '2026-03-30', paymentMethod: '月付', contractAmount: 200,
    });
    assert.deepEqual(rows.map((r) => [r.period_label, r.period_start, r.period_end, r.planned_amount]), [
      ['第1期', '2026-01-31', '2026-02-27', 100],
      ['第2期', '2026-02-28', '2026-03-30', 100],
    ]);
  });

  it('clamps a leap-day anniversary to the last day of February', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2024-02-29', endDate: '2025-02-27', paymentMethod: '年付', contractAmount: 0,
    });
    assert.deepEqual(rows.map((r) => [r.period_start, r.period_end]), [
      ['2024-02-29', '2025-02-27'],
    ]);
  });

  it('uses a single period for one-off settlement', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2026-01-01', endDate: '2026-12-31', paymentMethod: '结束后支付', contractAmount: 5000,
    });
    assert.deepEqual(rows, [
      { seq: 1, period_label: '全周期', period_start: '2026-01-01', period_end: '2026-12-31', planned_amount: 5000 },
    ]);
  });

  it('puts rounding remainder on the last period', () => {
    const rows = buildAcceptancePeriods({
      startDate: '2026-01-01', endDate: '2026-03-31', paymentMethod: '月付', contractAmount: 100,
    });
    assert.deepEqual(rows.map((r) => [r.period_start, r.period_end, r.planned_amount]), [
      ['2026-01-01', '2026-01-31', 33.33],
      ['2026-02-01', '2026-02-28', 33.33],
      ['2026-03-01', '2026-03-31', 33.34],
    ]);
  });

  it('returns empty for missing or inverted dates', () => {
    assert.deepEqual(buildAcceptancePeriods({ startDate: '', endDate: '2026-01-01', paymentMethod: '月付' }), []);
    assert.deepEqual(buildAcceptancePeriods({ startDate: '2026-05-01', endDate: '2026-04-01', paymentMethod: '月付' }), []);
  });
});

describe('summarizeAcceptances', () => {
  it('aggregates accepted, invoiced and received amounts', () => {
    const s = summarizeAcceptances([
      { status: '已验收', accepted_amount: 100, invoice_status: '已开票', invoice_amount: 100, received_amount: 60 },
      { status: '已验收', accepted_amount: 50, invoice_status: '未开票', invoice_amount: 20, received_amount: 0 },
      { status: '待验收', accepted_amount: 999, invoice_status: '未开票', invoice_amount: null, received_amount: null },
    ]);
    assert.deepEqual(s, {
      totalPeriods: 3,
      acceptedPeriods: 2,
      acceptedAmount: 150,
      invoicedAmount: 100,
      uninvoicedAcceptedAmount: 50,
      receivedAmount: 60,
      unreceivedAmount: 90,
    });
  });

  it('never reports negative outstanding amounts', () => {
    const s = summarizeAcceptances([
      { status: '已验收', accepted_amount: 10, invoice_status: '已开票', invoice_amount: 20, received_amount: 30 },
    ]);
    assert.equal(s.uninvoicedAcceptedAmount, 0);
    assert.equal(s.unreceivedAmount, 0);
  });

  it('handles empty input', () => {
    assert.equal(summarizeAcceptances([]).totalPeriods, 0);
    assert.equal(summarizeAcceptances(undefined).acceptedAmount, 0);
  });
});

const acceptedInvoiced = {
  status: '已验收',
  invoice_status: '已开票',
  expected_received_date: '2026-08-19',
  received_amount: 0,
};

describe('isCollectionOverdue', () => {
  it('warns only after the expected date when accepted, invoiced, and unpaid', () => {
    assert.equal(isCollectionOverdue(acceptedInvoiced, '2026-08-20'), true);
    assert.equal(isCollectionOverdue(acceptedInvoiced, '2026-08-19'), false);
  });

  it('stays quiet when payment exists or the period is not fully invoiced', () => {
    assert.equal(isCollectionOverdue({ ...acceptedInvoiced, received_amount: 1 }, '2026-08-20'), false);
    assert.equal(isCollectionOverdue({ ...acceptedInvoiced, received_amount: null }, '2026-08-20'), true);
    assert.equal(isCollectionOverdue({ ...acceptedInvoiced, invoice_status: '未开票' }, '2026-08-20'), false);
    assert.equal(isCollectionOverdue({ ...acceptedInvoiced, status: '待验收' }, '2026-08-20'), false);
    assert.equal(isCollectionOverdue({ ...acceptedInvoiced, expected_received_date: '' }, '2026-08-20'), false);
  });
});

describe('listOverdueCollections', () => {
  const projects = [
    { id: 'p1', name: '甲项目', manager: '郑晓恩' },
    { id: 'p2', name: '乙项目', manager: '刘亚杰', is_deleted: true },
    { id: 'p3', name: '丙项目', manager: '刘亚杰' },
  ];
  const rows = [
    { ...acceptedInvoiced, id: 'a1', project_id: 'p1', period_label: '第1期' },
    { ...acceptedInvoiced, id: 'a2', project_id: 'p2', period_label: '第1期' },
    { ...acceptedInvoiced, id: 'a3', project_id: 'p3', period_label: '第2期', expected_received_date: '2026-09-01' },
  ];

  it('shows each overdue period to an admin and hides deleted projects', () => {
    const items = listOverdueCollections(projects, rows, { today: '2026-09-02', userName: '刘亚杰', isAdmin: true });
    assert.deepEqual(items.map((x) => x.acceptanceId), ['a1', 'a3']);
    assert.equal(items[0].message, '项目超过回款日期，未收到回款！');
    assert.equal(items[0].projectName, '甲项目');
  });

  it('limits a non-admin to projects they manage', () => {
    const items = listOverdueCollections(projects, rows, { today: '2026-09-02', userName: '郑晓恩', isAdmin: false });
    assert.deepEqual(items.map((x) => x.projectId), ['p1']);
  });
});

describe('validateAcceptanceInvoiceRequest', () => {
  const ready = {
    status: '已验收', acceptedAmount: 100, requestInvoice: true, invoiceType: '专票', invoiceAmount: 100, pendingApproval: false,
  };

  it('allows a complete request and skips validation when not requesting an invoice', () => {
    assert.deepEqual(validateAcceptanceInvoiceRequest(ready), { ok: true });
    assert.deepEqual(validateAcceptanceInvoiceRequest({ ...ready, requestInvoice: false, status: '待验收' }), { ok: true });
  });

  it('rejects an invoice request that is not ready', () => {
    assert.equal(validateAcceptanceInvoiceRequest({ ...ready, pendingApproval: true }).error, '开票审批进行中，不能再次申请');
    assert.equal(validateAcceptanceInvoiceRequest({ ...ready, status: '待验收' }).error, '未验收不能申请开票');
    assert.equal(validateAcceptanceInvoiceRequest({ ...ready, acceptedAmount: 0 }).error, '请填写大于 0 的验收金额');
    assert.equal(validateAcceptanceInvoiceRequest({ ...ready, invoiceType: '' }).error, '请选择发票类型');
    assert.equal(validateAcceptanceInvoiceRequest({ ...ready, invoiceAmount: 0 }).error, '请填写开票金额');
  });
});

describe('acceptancePlanMatches', () => {
  it('rejects a calendar split that does not follow the contract dates', () => {
    const expected = buildAcceptancePeriods({
      startDate: '2026-12-11', endDate: '2027-12-10', paymentMethod: '季度付款',
    });
    const calendar = [
      { period_start: '2026-12-11', period_end: '2026-12-31' },
      { period_start: '2027-01-01', period_end: '2027-03-31' },
      { period_start: '2027-04-01', period_end: '2027-06-30' },
      { period_start: '2027-07-01', period_end: '2027-09-30' },
      { period_start: '2027-10-01', period_end: '2027-12-10' },
    ];
    assert.equal(acceptancePlanMatches(calendar, expected), false);
    assert.equal(acceptancePlanMatches(expected, expected), true);
  });
});

describe('invoiceUiStatus', () => {
  it('prefers invoiced, then a pending approval, otherwise uninvoiced', () => {
    assert.equal(invoiceUiStatus({ invoice_status: '已开票' }, { status: '待审核' }), '已开票');
    assert.equal(invoiceUiStatus({ invoice_status: '未开票' }, { status: '审核中' }), '审批中');
    assert.equal(invoiceUiStatus({ invoice_status: '未开票' }, { status: '已拒绝' }), '未开票');
    assert.equal(invoiceUiStatus({ invoice_status: '未开票' }, null), '未开票');
  });
});
