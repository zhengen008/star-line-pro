/**
 * 验收期次：从项目开始日按结算周期往后推（月 / 季 / 半年 / 年），或整期一次验收。
 * 纯函数，无外部依赖（供 node --test 直接加载）。
 */

/** 商务 / 立项统一的结算方式选项（决定验收周期） */
export const SETTLEMENT_METHODS = ['月付', '季付', '半年付', '年付', '结束后支付'];

const CYCLE_MONTHS = { month: 1, quarter: 3, half: 6, year: 12 };

export function resolveAcceptanceCycle(paymentMethod) {
  const m = String(paymentMethod || '');
  if (m.includes('半年')) return 'half';
  if (m.includes('月')) return 'month';
  if (m.includes('季')) return 'quarter';
  if (m.includes('年')) return 'year';
  return 'once';
}

function parseDate(s) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!match) return null;
  return { y: +match[1], m: +match[2], d: +match[3] };
}

const pad = (n) => String(n).padStart(2, '0');
const fmt = ({ y, m, d }) => `${y}-${pad(m)}-${pad(d)}`;
const toKey = ({ y, m, d }) => y * 10000 + m * 100 + d;
const lastDayOfMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function addMonths(date, months) {
  let y = date.y;
  let m = date.m + months;
  while (m > 12) { m -= 12; y += 1; }
  while (m < 1) { m += 12; y -= 1; }
  return { y, m, d: Math.min(date.d, lastDayOfMonth(y, m)) };
}

function prevDay(date) {
  const dt = new Date(Date.UTC(date.y, date.m - 1, date.d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function splitAmount(total, n) {
  const cents = Math.round((Number(total) || 0) * 100);
  const base = Math.floor(cents / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? cents - base * (n - 1) : base) / 100);
}

export function buildAcceptancePeriods({ startDate, endDate, paymentMethod, contractAmount } = {}) {
  const start = parseDate(startDate);
  const end = parseDate(endDate);
  if (!start || !end || toKey(end) < toKey(start)) return [];

  const cycle = resolveAcceptanceCycle(paymentMethod);
  const ranges = [];

  if (cycle === 'once') {
    ranges.push({ label: '全周期', from: start, to: end });
  } else {
    const len = CYCLE_MONTHS[cycle];
    for (let i = 1; i <= 480; i += 1) {
      const from = i === 1 ? start : addMonths(start, (i - 1) * len);
      if (toKey(from) > toKey(end)) break;
      const naturalEnd = prevDay(addMonths(start, i * len));
      const to = toKey(naturalEnd) < toKey(end) ? naturalEnd : end;
      if (toKey(to) < toKey(from)) break;
      ranges.push({ label: `第${i}期`, from, to });
      if (toKey(to) >= toKey(end)) break;
    }
  }

  const amounts = splitAmount(contractAmount, ranges.length);
  return ranges.map((r, i) => ({
    seq: i + 1,
    period_label: r.label,
    period_start: fmt(r.from),
    period_end: fmt(r.to),
    planned_amount: amounts[i],
  }));
}

const num = (v) => Number(v) || 0;
const round2 = (v) => Math.round(v * 100) / 100;

export function summarizeAcceptances(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  const accepted = list.filter((r) => r.status === '已验收');
  const acceptedAmount = round2(accepted.reduce((s, r) => s + num(r.accepted_amount), 0));
  const invoicedAmount = round2(list.filter((r) => r.invoice_status === '已开票').reduce((s, r) => s + num(r.invoice_amount), 0));
  const receivedAmount = round2(list.reduce((s, r) => s + num(r.received_amount), 0));
  return {
    totalPeriods: list.length,
    acceptedPeriods: accepted.length,
    acceptedAmount,
    invoicedAmount,
    uninvoicedAcceptedAmount: Math.max(0, round2(acceptedAmount - invoicedAmount)),
    receivedAmount,
    unreceivedAmount: Math.max(0, round2(acceptedAmount - receivedAmount)),
  };
}

const OVERDUE_MESSAGE = '项目超过回款日期，未收到回款！';

export function isCollectionOverdue(row, today) {
  const expected = String(row?.expected_received_date || '').slice(0, 10);
  const day = String(today || '').slice(0, 10);
  if (!expected || !day || expected >= day) return false;
  if (row.status !== '已验收' || row.invoice_status !== '已开票') return false;
  const received = Number(row.received_amount);
  return !(Number.isFinite(received) && received > 0);
}

export function listOverdueCollections(projects, acceptances, { today, userName, isAdmin } = {}) {
  const visible = new Map();
  for (const project of projects || []) {
    if (!project || project.is_deleted) continue;
    if (isAdmin || project.manager === userName) visible.set(project.id, project);
  }
  const items = [];
  for (const row of acceptances || []) {
    const project = visible.get(row.project_id);
    if (!project || !isCollectionOverdue(row, today)) continue;
    items.push({
      projectId: project.id,
      projectName: project.name,
      acceptanceId: row.id,
      periodLabel: row.period_label,
      expectedDate: String(row.expected_received_date).slice(0, 10),
      message: OVERDUE_MESSAGE,
    });
  }
  return items;
}

export function validateAcceptanceInvoiceRequest({
  status,
  acceptedAmount,
  requestInvoice,
  invoiceType,
  invoiceAmount,
  pendingApproval,
} = {}) {
  if (!requestInvoice) return { ok: true };
  if (pendingApproval) return { ok: false, error: '开票审批进行中，不能再次申请' };
  if (status !== '已验收') return { ok: false, error: '未验收不能申请开票' };
  if (!(Number(acceptedAmount) > 0)) return { ok: false, error: '请填写大于 0 的验收金额' };
  if (invoiceType !== '普票' && invoiceType !== '专票') return { ok: false, error: '请选择发票类型' };
  if (!(Number(invoiceAmount) > 0)) return { ok: false, error: '请填写开票金额' };
  return { ok: true };
}

export function acceptancePlanMatches(existing, expected) {
  if (!Array.isArray(existing) || !Array.isArray(expected) || existing.length !== expected.length) return false;
  return existing.every((row, i) => row.period_start === expected[i].period_start && row.period_end === expected[i].period_end);
}

export function invoiceUiStatus(row, approval) {
  if (row?.invoice_status === '已开票') return '已开票';
  if (approval && (approval.status === '待审核' || approval.status === '审核中')) return '审批中';
  return '未开票';
}
