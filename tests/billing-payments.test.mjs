import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
function load(file, mocks, cache = new Map()) {
  const filename = path.resolve(root, file);
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const code = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const localRequire = (specifier) => {
    if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
    if (specifier.startsWith('.') || specifier.startsWith('@/')) {
      const target = specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) : path.resolve(path.dirname(filename), specifier);
      return load(existsSync(`${target}.ts`) ? `${target}.ts` : target, mocks, cache);
    }
    return require(specifier);
  };
  vm.runInNewContext(code, { module, exports: module.exports, require: localRequire, console, Error, Date, queueMicrotask, Image: class { set src(_value) { this.onerror?.(); } } }, { filename });
  return module.exports;
}

function database(initial = {}, today = '2083-12-01') {
  const records = new Map(Object.entries(initial));
  let readCount = 0;
  const listeners = new Set();
  let sequence = 0;
  let lockRace = false;
  let raceAdvance = null;
  const ref = (value) => ({ path: value, id: value.split('/').at(-1) });
  const snapshot = (reference) => ({ id: reference.id, ref: reference, exists: () => records.has(reference.path), data: () => records.get(reference.path) });
  const firestore = {
    collection: (_db, ...parts) => ref(parts.join('/')),
    doc: (parent, ...parts) => ref(parts.length ? parts.join('/') : `${parent.path}/generated-${++sequence}`),
    where: (field, op, value) => ({ field, op, value }),
    query: (reference, ...filters) => ({ ...reference, filters }),
    orderBy: () => ({}),
    getDoc: async (reference) => snapshot(reference),
    onSnapshot: (reference, onChange, onError) => {
      const listener = { reference, onChange, onError };
      listeners.add(listener);
      void firestore.getDocs(reference).then(onChange, onError);
      return () => listeners.delete(listener);
    },
    getDocs: async (reference) => {
      readCount++;
      const docs = [...records.keys()].filter((key) => key.startsWith(`${reference.path}/`))
        .filter((key) => (reference.filters ?? []).every(({ field, op, value }) => !field || (op === ">=" ? records.get(key)[field] >= value : op === "<=" ? records.get(key)[field] <= value : records.get(key)[field] === value)))
        .map((key) => snapshot(ref(key)));
      return { docs, forEach: (callback) => docs.forEach(callback) };
    },
    serverTimestamp: () => 'server-time',
    runTransaction: async (_db, callback) => {
      const mutations = [];
      let writing = false;
      const result = await callback({
        get: async (reference) => {
          assert.equal(writing, false, 'Firestore transactions must read before writing');
          if (lockRace && reference.path.startsWith('invoiceLocks/')) {
            records.set(reference.path, { studentId: 's1', generation: 99 });
            lockRace = false;
          }
          if (raceAdvance && reference.path === raceAdvance.path) {
            records.set(reference.path, { ...records.get(reference.path), ...raceAdvance.data });
            raceAdvance = null;
          }
          return snapshot(reference);
        },
        set: (reference, value) => { writing = true; mutations.push(() => records.set(reference.path, value)); },
        update: (reference, value) => { writing = true; mutations.push(() => records.set(reference.path, { ...records.get(reference.path), ...value })); },
      });
      mutations.forEach((mutation) => mutation());
      return result;
    },
  };
  const mocks = { 'firebase/firestore': firestore, '@/firebase/config': { db: {} }, '@/utils/calendar-date': { getKathmanduToday: () => ({ bs: today }) } };
  return {
    records,
    get readCount() { return readCount; },
    get listenerCount() { return listeners.size; },
    notify: async (collection) => {
      await Promise.all([...listeners].filter((listener) => !collection || listener.reference.path === collection)
        .map(async (listener) => listener.onChange(await firestore.getDocs(listener.reference))));
      await new Promise(setImmediate);
    },
    unbilled: load('src/features/finance/services/unbilled-bills.service.ts', mocks),
    fees: load('src/features/finance/services/fee-calculation.service.ts', mocks),
    invoices: load('src/features/finance/services/invoice.service.ts', mocks),
    history: load('src/features/finance/services/billing-history.service.ts', mocks),
    raceGeneration: () => { lockRace = true; },
    raceAdvance: (path, data) => { raceAdvance = { path, data }; },
  };
}
const enrollment = { studentId: 's1', studentName: 'Test Student', studentCode: 'ST1', activityId: 'a1', activityName: 'Music', status: 'Active', countedMonthly: false, sessionFee: 100, monthlyFee: 1000, expectedSessionsPerMonth: 10, enrollmentDate: '2083-05-01' };
const attendance = (date, overrides = {}) => ({ studentId: 's1', enrollmentId: 'e1', activityId: 'a1', sessionDateBS: date, status: 'Present', ...overrides });
const options = (day = '12', extra = {}) => ({ invoiceDate: `2083-06-${day}`, billingDate: `2083-06-${day}`, ...extra });
const calculate = (db, day = '12', extra = {}) => db.fees.calculateStudentMonthlyFee('s1', '2083-06', options(day, extra));
const generate = (db, day = '12', extra = {}) => db.invoices.createInvoiceFromStudentFee('s1', '2083-06', options(day, extra));

test('an optional After School total overrides the automatic amount and stays fixed through discounts, advances and rate changes', async () => {
  const { defaultBillingSelection, applyBillingSelection } = load('src/features/finance/services/billing-selection.service.ts', {});
  const db = database({
    'activities/after': { activityName: 'After School', activityCode: 'AS' },
    'enrollments/e1': { ...enrollment, activityId: 'after', activityName: 'Old name', countedMonthly: true, monthlyFee: 5000 },
    'enrollments/e2': { ...enrollment, activityId: 'music' },
    'attendances/music': attendance('2083-06-02', { enrollmentId: 'e2', activityId: 'music' }),
    'financeIncome/advance': { studentId: 's1', category: 'Student Fee (Advance)', incomeDate: '2083-06-01', amount: 200 },
  });
  const period = { startMonth: '2083-05', months: 2 };
  const summary = await calculate(db, '12', period);
  assert.equal(summary.totalAmount, 10100, 'After School is calculated automatically by default');
  const selection = defaultBillingSelection(summary);
  assert.equal(selection.e1.included, true);
  assert.equal(selection.e1.manualAmount, undefined);
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 10100);
  selection.e1.manualAmount = 1750.25;
  const preview = applyBillingSelection(summary, selection);
  assert.equal(preview.totalAmount, 1850.25);
  assert.equal(preview.lines[0].monthlyFeeAmount, 1750.25);
  db.records.set('enrollments/e1', { ...db.records.get('enrollments/e1'), monthlyFee: 9999 });
  const id = await generate(db, '12', { ...period, selection, discount: 50 });
  const invoice = db.records.get(`invoices/${id}`);
  assert.equal(invoice.subtotal, preview.totalAmount);
  assert.equal(invoice.totalAmount, 1800.25);
  assert.equal(invoice.paidAmount, 200);
  assert.equal(invoice.dueAmount, 1600.25);
  assert.equal(invoice.lines[0].manualAmount, 1750.25);
  assert.equal(invoice.lines[0].amount, 1750.25);
  assert.deepEqual([...invoice.lines[0].billedMonths], ['2083-05', '2083-06']);
  assert.equal((await calculate(db, '12', period)).totalAmount, 0);
  await assert.rejects(generate(db, '12', { ...period, selection }), /Selected charges have changed/);
  db.records.set('activities/after', { activityName: 'Renamed Program', activityCode: 'AS' });
  const saved = await db.invoices.getInvoiceById(id);
  const display = load('src/features/finance/components/invoice-document.ts', {});
  assert.equal(display.billingLineQuantity(saved.lines[0]), '1 charge');
  assert.equal(display.billingLineRate(saved.lines[0]), 1750.25);
  assert.match(display.billingLineDetail(saved.lines[0]), /Manual total.*2083-05, 2083-06/);
});

test('any activity can use a manual total without a configured fee and reserve only selected dates', async () => {
  const { defaultBillingSelection, hasUnbilledCharges } = load('src/features/finance/services/billing-selection.service.ts', {});
  const db = database({
    'enrollments/e1': { ...enrollment, activityName: 'Music', sessionFee: 0, monthlyFee: 0 },
    'attendances/first': attendance('2083-06-02'),
    'attendances/second': attendance('2083-06-03'),
  });
  const summary = await calculate(db);
  const selection = defaultBillingSelection(summary);
  assert.equal(summary.totalAmount, 0);
  assert.equal(selection.e1.included, true);
  selection.e1.attendanceDates = ['2083-06-02'];
  selection.e1.manualAmount = 425;
  const id = await generate(db, '12', { selection });
  const line = db.records.get(`invoices/${id}`).lines[0];
  assert.equal(line.amount, 425);
  assert.equal(line.sessionAmount, 425);
  assert.equal(line.monthlyFeeAmount, 0);
  assert.deepEqual([...line.attendanceDates], ['2083-06-02']);
  assert.deepEqual([...line.attendanceIds], ['first']);
  const remaining = await calculate(db);
  assert.equal(hasUnbilledCharges(remaining.lines[0]), true);
  assert.deepEqual([...remaining.lines[0].attendanceDates], ['2083-06-03']);
  await assert.rejects(generate(db), /no new monthly fees/i);
});

test('cleared and invalid overrides block saving while unedited and excluded activities remain automatic', async () => {
  const { defaultBillingSelection, applyBillingSelection, manualBillingError } = load('src/features/finance/services/billing-selection.service.ts', {});
  const db = database({
    'enrollments/e1': { ...enrollment, activityName: 'Music', countedMonthly: true },
    'enrollments/e2': { ...enrollment, activityId: 'a2', activityName: 'Art', countedMonthly: true },
  });
  const summary = await calculate(db);
  const selection = defaultBillingSelection(summary);
  assert.equal(manualBillingError(summary, selection), '');
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 2000);
  for (const manualAmount of ['', 0, -5, NaN, Infinity, 0.001, Number.MAX_VALUE]) {
    selection.e1.manualAmount = manualAmount;
    assert.match(manualBillingError(summary, selection), /Enter a total greater than zero/);
    assert.equal(applyBillingSelection(summary, selection).totalAmount, 1000);
    await assert.rejects(generate(db, '12', { selection }), /Enter a total greater than zero/);
  }
  assert.equal([...db.records.keys()].some((key) => key.startsWith('invoices/')), false);
  selection.e1.manualAmount = 500;
  selection.e1.months = [];
  assert.equal(manualBillingError(summary, selection), '');
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 1000, 'an amount without selected periods creates no charge');
  selection.e1.months = ['2083-06'];
  selection.e1.included = false;
  selection.e2.manualAmount = 20;
  const id = await generate(db, '12', { selection });
  assert.equal(db.records.get(`invoices/${id}`).totalAmount, 20, 'Art also supports an entered total');
  assert.equal(db.records.get(`invoices/${id}`).lines.length, 1);
  assert.equal(db.records.get(`invoices/${id}`).lines[0].manualAmount, 20);
});

for (const activityName of ['After School', 'Art']) test(`${activityName} starts automatic, supports editing, and can restore the calculated total`, async () => {
  const Editor = load('src/features/finance/components/BillingChargeEditor.tsx', {}).default;
  const { defaultBillingSelection, applyBillingSelection, manualBillingError } = load('src/features/finance/services/billing-selection.service.ts', {});
  const db = database({ 'enrollments/e1': { ...enrollment, activityName, countedMonthly: true, monthlyFee: 5000 } });
  const summary = await calculate(db, '12', { startMonth: '2083-05', months: 2 });
  let selection = defaultBillingSelection(summary);
  const controls = () => {
    const found = [];
    const visit = (node) => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== 'object') return;
      if (node.type === 'input' || node.type === 'button') found.push(node);
      visit(node.props?.children);
    };
    visit(Editor({ summary, selection, onChange: (value) => { selection = value; }, disabled: false }));
    return found;
  };
  const amountInput = () => controls().find((node) => node.props['aria-label'] === `${activityName} total for this invoice`);
  const reset = () => controls().find((node) => node.props['aria-label'] === `Use calculated amount for ${activityName}`).props.onClick();
  const lastMonth = () => controls().filter((node) => node.props.type === 'checkbox').at(-1);
  assert.equal(amountInput().props.value, 10000);
  assert.equal(amountInput().props.disabled, false);
  lastMonth().props.onChange({ target: { checked: false } });
  assert.equal(amountInput().props.value, 5000);
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 5000);
  amountInput().props.onChange({ target: { value: '3500.75' } });
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 3500.75);
  lastMonth().props.onChange({ target: { checked: true } });
  assert.equal(amountInput().props.value, 3500.75);
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 3500.75);
  amountInput().props.onChange({ target: { value: '2000' } });
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 2000);
  amountInput().props.onChange({ target: { value: '' } });
  assert.match(manualBillingError(summary, selection), /Enter a total greater than zero/);
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 0);
  reset();
  assert.equal(manualBillingError(summary, selection), '');
  assert.equal(amountInput().props.value, 10000);
  const automatic = applyBillingSelection(summary, selection);
  assert.equal(automatic.totalAmount, 10000);
  assert.equal(automatic.lines[0].manualAmount, undefined);
  const id = await generate(db, '12', { startMonth: '2083-05', months: 2, selection });
  assert.equal(db.records.get(`invoices/${id}`).totalAmount, 10000);
  assert.equal(db.records.get(`invoices/${id}`).lines[0].manualAmount, undefined);
});

test('unbilled roster includes automatically calculated After School fees without requiring an override', async () => {
  const db = database({
    'students/s1': { fullName: 'Test Student', studentCode: 'ST1', status: 'Active' },
    'enrollments/e1': { ...enrollment, activityName: 'After School', countedMonthly: true },
  });
  const data = await db.fees.loadBillingPreviewData();
  const report = await db.unbilled.calculateBillingRoster(data, '2083-06-05', '2083-06-12');
  assert.equal(report.pending.length, 1);
  assert.equal(report.readyCount, 1);
  assert.equal(report.reviewCount, 0);
  assert.equal(report.totalAmount, 1000);
  assert.ok(report.pending[0].summary);
  assert.equal(report.pending[0].reason, '');
  const id = await generate(db);
  assert.equal(db.records.get(`invoices/${id}`).totalAmount, 1000);
  assert.equal(db.records.get(`invoices/${id}`).lines[0].manualAmount, undefined);
});

// Actual service calls run against an isolated transaction-aware Firestore double.
test('repeat generation bills only new attendance and accounts for payments through the inclusive cutoff', async () => {
  const db = database({ 'enrollments/e1': enrollment, 'attendances/a1': attendance('2083-06-02'), 'attendances/a2': attendance('2083-06-08'), 'attendances/future': attendance('2083-06-20') });
  const id = await generate(db, '10');
  assert.equal(db.records.get(`invoices/${id}`).totalAmount, 200);
  db.records.set('financePayments/p1', { invoiceId: id, amount: 60, paymentDate: '2083-06-12' }); // legacy receipt without studentId/status
  db.records.set('financePayments/p2', { invoiceId: id, amount: 40, paymentDate: '2083-06-13', status: 'paid' });
  db.records.set('financePayments/cancelled', { invoiceId: id, amount: 500, paymentDate: '2083-06-10', status: 'cancelled' });
  db.records.set('financePayments/pending', { invoiceId: id, amount: 500, paymentDate: '2083-06-10', status: 'pending' });
  db.records.set('financePayments/deleted', { invoiceId: id, amount: 500, paymentDate: '2083-06-10', deletedAt: 'deleted' });
  db.records.set('financePayments/other', { invoiceId: 'other', studentId: 'other', amount: 500, paymentDate: '2083-06-10' });
  let summary = await calculate(db);
  assert.equal(summary.paidThroughDate, 60);
  assert.equal(summary.previousBalance, 140);
  assert.equal(summary.totalAmount, 0);
  await assert.rejects(generate(db), /No new fees/);
  db.records.set('attendances/new', attendance('2083-06-12'));
  summary = await calculate(db);
  assert.equal(summary.grossAmount, 300);
  assert.equal(summary.previouslyBilledAmount, 200);
  assert.equal(summary.totalAmount, 100);
  const next = await generate(db);
  assert.notEqual(id, next);
  assert.equal(db.records.get(`invoices/${next}`).totalAmount, 100);
  assert.deepEqual([...db.records.get(`invoices/${next}`).lines[0].attendanceIds], ['new']);
  assert.equal(db.records.get(`invoices/${id}`).totalAmount, 200, 'original invoice stays intact');
  assert.equal((await calculate(db)).totalAmount, 0);
  assert.equal((await calculate(db, '20')).totalAmount, 100);
});

test('advances are dated payments and preserve the full new invoice total', async () => {
  const db = database({
    'enrollments/e1': enrollment, 'attendances/a1': attendance('2083-06-02'),
    'financeIncome/advance': { studentId: 's1', category: 'Student Fee (Advance)', amount: 80, appliedAmount: 20, incomeDate: '2083-06-12' },
    'financeIncome/later': { studentId: 's1', category: 'Student Fee (Advance)', amount: 900, incomeDate: '2083-06-13' },
    'financeIncome/deleted': { studentId: 's1', category: 'Student Fee (Advance)', amount: 900, incomeDate: '2083-06-01', deletedAt: 'deleted' },
    'financeIncome/other': { studentId: 's2', category: 'Student Fee (Advance)', amount: 900, incomeDate: '2083-06-01' },
  });
  assert.equal((await calculate(db)).availableAdvance, 60);
  const id = await generate(db, '12', { discount: 10 });
  const invoice = db.records.get(`invoices/${id}`);
  assert.equal(invoice.subtotal, 100);
  assert.equal(invoice.totalAmount, 90);
  assert.equal(invoice.paidAmount, 60);
  assert.equal(invoice.dueAmount, 30);
  assert.equal(invoice.status, 'Partially Paid');
  assert.equal(db.records.get('financeIncome/advance').appliedAmount, 80);
  assert.equal(db.records.get('financeIncome/later').appliedAmount, undefined);
  const summary = await calculate(db);
  assert.equal(summary.previousInvoiceTotal, 90);
  assert.equal(summary.paidThroughDate, 60);
  assert.equal(summary.previousBalance, 30);
  assert.equal(summary.availableAdvance, 0);
});

test('fully covering advances mark the invoice paid and retain unused credit', async () => {
  const db = database({ 'enrollments/e1': enrollment, 'attendances/a1': attendance('2083-06-02'), 'financeIncome/advance': { studentId: 's1', category: 'Student Fee (Advance)', amount: 150, incomeDate: '2083-06-01' } });
  const id = await generate(db);
  const invoice = db.records.get(`invoices/${id}`);
  assert.equal(invoice.totalAmount, 100);
  assert.equal(invoice.paidAmount, 100);
  assert.equal(invoice.dueAmount, 0);
  assert.equal(invoice.status, 'Paid');
  assert.equal((await calculate(db)).availableAdvance, 50);
});

test('monthly fees are reserved across overlapping periods, even on unpaid invoices', async () => {
  const db = database({ 'enrollments/e1': { ...enrollment, countedMonthly: true } });
  await generate(db);
  const future = { invoiceDate: '2083-07-12', billingDate: '2083-07-12', startMonth: '2083-06', months: 2 };
  const summary = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', future);
  assert.equal(summary.grossAmount, 2000);
  assert.equal(summary.previouslyBilledAmount, 1000);
  assert.equal(summary.totalAmount, 1000);
  assert.equal(summary.previousBalance, 1000);
  const id = await db.invoices.createInvoiceFromStudentFee('s1', '2083-07', future);
  assert.deepEqual([...db.records.get(`invoices/${id}`).lines[0].billedMonths], ['2083-07']);
  assert.equal((await db.fees.calculateStudentMonthlyFee('s1', '2083-07', future)).totalAmount, 0);
});

test('legacy paid invoices reserve their monthly fees and attendance without copying payment to a new invoice', async () => {
  const db = database({
    'enrollments/e1': enrollment,
    'attendances/a1': attendance('2083-06-01'), 'attendances/a2': attendance('2083-06-02'), 'attendances/a3': attendance('2083-06-03'),
    'invoices/legacy': { studentId: 's1', invoiceDate: '2083-06-02', billingMonth: '2083-06', totalAmount: 150, advanceApplied: 50, status: 'Paid', lines: [{ enrollmentId: 'e1', sessionCount: 2, amount: 200 }] },
    'financePayments/receipt': { invoiceId: 'legacy', amount: 150, paymentDate: '2083-06-02' },
  });
  const summary = await calculate(db);
  assert.equal(summary.totalAmount, 100);
  assert.equal(summary.previousInvoiceTotal, 200);
  assert.equal(summary.paidThroughDate, 200);
  assert.equal(summary.previousBalance, 0);
  const id = await generate(db);
  assert.equal(db.records.get(`invoices/${id}`).paidAmount, 0);
  assert.equal(db.records.get(`invoices/${id}`).dueAmount, 100);
  const monthly = database({
    'enrollments/e1': { ...enrollment, countedMonthly: true },
    'invoices/legacy': { studentId: 's1', invoiceDate: '2083-07-02', billingMonth: '2083-07', status: 'Paid', totalAmount: 2000, lines: [{ enrollmentId: 'e1', countedMonthly: true, monthlyFee: 1000, monthlyFeeAmount: 2000, amount: 2000 }] },
  });
  assert.equal((await calculate(monthly)).totalAmount, 0, 'future invoice reservations also prevent duplicate backdated billing');
});

test('cancelled/deleted invoices release fee events and deleted/absent attendance is excluded', async () => {
  for (const state of [{ status: 'Cancelled' }, { deletedAt: 'deleted' }]) {
    const db = database({
      'enrollments/e1': enrollment,
      'attendances/a1': attendance('2083-06-01'),
      'attendances/a2': attendance('2083-06-01', { status: 'Absent' }),
      'attendances/a3': attendance('2083-06-01', { deletedAt: 'deleted' }),
      'invoices/old': { studentId: 's1', invoiceDate: '2083-06-01', billingMonth: '2083-06', totalAmount: 100, lines: [{ enrollmentId: 'e1', attendanceIds: ['a1'], amount: 100 }], ...state },
    });
    const summary = await calculate(db);
    assert.equal(summary.totalAmount, 100);
    assert.equal(summary.previousInvoiceTotal, 0);
  }
});

test('AD dates normalize and same-day receipts count while later dates do not', () => {
  const db = database();
  const bs = db.history.billingDateKey('2026-10-14');
  assert.match(bs, /^2083-/);
  assert.equal(db.history.receivedBy('2026-10-14', bs), true);
  assert.equal(db.history.receivedBy('2026-10-15', bs), false);
  assert.equal(db.history.receivedBy('', bs), false);
  assert.equal(db.history.receivedBy('invalid', bs), false);
});

test('a concurrent generation aborts without consuming an advance or saving duplicate fees', async () => {
  const db = database({ 'enrollments/e1': enrollment, 'attendances/a1': attendance('2083-06-02'), 'financeIncome/advance': { studentId: 's1', category: 'Student Fee (Advance)', amount: 100, incomeDate: '2083-06-01' } });
  db.raceGeneration();
  await assert.rejects(generate(db), /Another invoice was generated/);
  assert.equal([...db.records.keys()].filter((key) => key.startsWith('invoices/')).length, 0);
  assert.equal(db.records.get('financeIncome/advance').appliedAmount, undefined);
});

test('advance eligibility is rechecked inside the transaction', async () => {
  for (const change of [{ incomeDate: '2083-06-13' }, { appliedAmount: 100 }, { studentId: 's2' }, { category: 'Student Fee' }]) {
    const db = database({ 'enrollments/e1': enrollment, 'attendances/a1': attendance('2083-06-02'), 'financeIncome/advance': { studentId: 's1', category: 'Student Fee (Advance)', amount: 100, incomeDate: '2083-06-01' } });
    db.raceAdvance('financeIncome/advance', change);
    const id = await generate(db);
    assert.equal(db.records.get(`invoices/${id}`).paidAmount, 0);
    assert.equal(db.records.get(`invoices/${id}`).dueAmount, 100);
  }
});

test('legacy multi-month attendance invoices recover their coverage from creation month', async () => {
  const db = database({
    'enrollments/e1': enrollment,
    'attendances/a1': attendance('2083-06-10'),
    'attendances/a2': attendance('2083-07-10'),
    'invoices/legacy': { studentId: 's1', invoiceDate: '2083-07-12', billingMonth: '2083-07', totalAmount: 200, createdAt: { toDate: () => new Date('2026-10-01T10:00:00Z') }, lines: [{ enrollmentId: 'e1', sessionCount: 2, amount: 200 }] },
  });
  const summary = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', { billingDate: '2083-07-12', startMonth: '2083-06', months: 2 });
  assert.equal(summary.totalAmount, 0);
  assert.equal(summary.previouslyBilledAmount, 200);
});

test('calendar counts distinct held dates, including absences, only for the enrolled activity and billing range', async () => {
  const db = database({
    'enrollments/e1': { ...enrollment, enrollmentDate: '2083-06-02' },
    'attendances/before': attendance('2083-06-01'),
    'attendances/present': attendance('2083-06-02'),
    'attendances/duplicate': attendance('2083-06-02'),
    'attendances/absent': attendance('2083-06-03', { status: 'Absent' }),
    'attendances/other-student': attendance('2083-06-04', { studentId: 's2', enrollmentId: 'e2' }),
    'attendances/other-activity': attendance('2083-06-05', { activityId: 'a2', studentId: 's2', enrollmentId: 'e3' }),
    'attendances/later': attendance('2083-06-13'),
    'attendances/deleted': attendance('2083-06-06', { deletedAt: 'deleted' }),
    'calendar_entries/planned': { dateBS: '2083-06-07', activityId: 'a1', type: 'class' },
  });
  const summary = await calculate(db);
  assert.equal(summary.lines[0].takenSessions, 1);
  assert.equal(summary.lines[0].heldSessions, 3);
  assert.equal(summary.totalAmount, 100);
  const id = await generate(db);
  const line = db.records.get(`invoices/${id}`).lines[0];
  assert.equal(line.takenSessions, 1);
  assert.equal(line.heldSessions, 3);
  assert.equal(line.sessionCount, 1);
  assert.deepEqual([...line.attendanceDates], ['2083-06-02']);
  assert.equal((await calculate(db)).totalAmount, 0, 'duplicate record IDs cannot charge the date twice');
});

test('legacy daily attendance uses the calendar fallback and stays reserved when individual records replace it', async () => {
  const db = database({
    'enrollments/e1': enrollment,
    'daily_attendances/day1': { sessionDateBS: '2083-06-02', attendances: [attendance('', { sessionDateBS: undefined })] },
    'daily_attendances/day2': { sessionDateBS: '2083-06-03', attendances: [attendance('2083-06-03')] },
    'attendances/absent': attendance('2083-06-03', { status: 'Absent' }),
    'attendances/deleted': attendance('2083-06-04', { deletedAt: 'deleted' }),
    'daily_attendances/deleted': { sessionDateBS: '2083-06-04', attendances: [attendance('2083-06-04')] },
  });
  let summary = await calculate(db);
  assert.equal(summary.lines[0].takenSessions, 1, 'individual absent mark takes precedence over daily present mark');
  assert.equal(summary.lines[0].heldSessions, 2);
  const id = await generate(db);
  assert.equal(db.records.get(`invoices/${id}`).totalAmount, 100);
  db.records.set('attendances/replacement', attendance('2083-06-02'));
  summary = await calculate(db);
  assert.equal(summary.totalAmount, 0, 'same class with a new record ID must not be rebilled');
});

test('future logged attendance is not a happened class even when billing ahead', async () => {
  const db = database({
    'enrollments/e1': enrollment,
    'attendances/today': attendance('2083-06-28'),
    'attendances/future': attendance('2083-07-02'),
  }, '2083-06-28');
  const summary = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', {
    billingDate: '2083-07-12', startMonth: '2083-06', months: 2,
  });
  assert.equal(summary.lines[0].takenSessions, 1);
  assert.equal(summary.lines[0].heldSessions, 1);
  assert.equal(summary.totalAmount, 100);
});

test('invoice quantities show plain billed class counts and monthly periods', async () => {
  const display = load('src/features/finance/components/invoice-document.ts', {});
  const db = database({ 'enrollments/e1': { ...enrollment, countedMonthly: true } });
  const oneMonth = (await calculate(db)).lines[0];
  assert.equal(display.billingLineQuantity(oneMonth), '1 month');
  assert.equal(display.billingLineRate(oneMonth), 1000);
  const twoMonths = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', {
    billingDate: '2083-07-12', startMonth: '2083-06', months: 2,
  });
  assert.equal(display.billingLineQuantity(twoMonths.lines[0]), '2 months');
  assert.equal(twoMonths.totalAmount, 2000);
  await generate(db);
  const overlapping = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', {
    billingDate: '2083-07-12', startMonth: '2083-06', months: 2,
  });
  assert.equal(display.billingLineQuantity(overlapping.lines[0]), '1 month', 'only the newly billed month is shown');
  assert.equal(display.billingLineQuantity({ monthlyFee: 1000, monthlyFeeAmount: 2000, countedMonthly: true }), '2 months', 'legacy monthly invoices derive quantity from their saved amount');
  assert.equal(display.billingLineQuantity({ sessionCount: 3, expectedSessions: 10 }), '3', 'legacy expected count is not shown as held');
  assert.equal(display.billingLineQuantity({ takenSessions: 4, heldSessions: 6, sessionCount: 1 }), '1', 'only classes charged on this invoice are counted');
  assert.equal(display.billingLineQuantity({ sessionCount: 10, heldSessions: 10 }), '10');
  assert.equal(display.billingLineQuantity({ attendedSessions: 0, takenSessions: 4 }), '0', 'a preview with no new charges does not count previously billed classes');
  assert.equal(display.billingLineDetail({ sessionCount: 1 }), 'Class dates not recorded');
});

test('calendar counts span the selected months and preserve the same session on subsequent bills', async () => {
  const db = database({
    'enrollments/e1': enrollment,
    'attendances/old': attendance('2083-05-04'),
    'attendances/new': attendance('2083-06-04'),
    'attendances/missed': attendance('2083-05-05', { status: 'Absent' }),
  });
  const first = await generate(db);
  const next = await generate(db, '12', { startMonth: '2083-05', months: 2 });
  const original = db.records.get(`invoices/${first}`).lines[0];
  const line = db.records.get(`invoices/${next}`).lines[0];
  assert.equal(original.heldSessions, 1);
  assert.equal(line.takenSessions, 2);
  assert.equal(line.heldSessions, 3);
  assert.equal(line.sessionCount, 1);
  assert.equal(line.amount, 100);
  const display = load('src/features/finance/components/invoice-document.ts', {});
  assert.equal(display.billingLineQuantity(line), '1');
  assert.equal(display.billingLineDetail(line), 'Class dates (BS): 2083-05-04', 'only the date charged on this invoice is listed');
});

test('a bill issued on next month day 4 can charge only the selected previous monthly fee', async () => {
  const db = database({ 'enrollments/e1': { ...enrollment, countedMonthly: true } });
  const selection = { e1: { included: true, months: ['2083-06'], attendanceDates: [] } };
  const id = await db.invoices.createInvoiceFromStudentFee('s1', '2083-07', {
    invoiceDate: '2083-07-04', billingDate: '2083-07-04', startMonth: '2083-06', months: 2, selection,
  });
  const invoice = db.records.get(`invoices/${id}`);
  assert.equal(invoice.invoiceDate, '2083-07-04');
  assert.equal(invoice.totalAmount, 1000);
  assert.deepEqual([...invoice.lines[0].billedMonths], ['2083-06']);
  const remaining = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', { billingDate: '2083-07-04', startMonth: '2083-06', months: 2 });
  assert.equal(remaining.totalAmount, 1000);
  assert.deepEqual([...remaining.lines[0].billedMonths], ['2083-07']);
});

test('issue date does not extend the fee period and payments still count through issue date', async () => {
  const db = database({
    'enrollments/e1': { ...enrollment, countedMonthly: true },
    'financeIncome/advance': { studentId: 's1', category: 'Student Fee (Advance)', amount: 200, incomeDate: '2083-07-03' },
    'financeIncome/future': { studentId: 's1', category: 'Student Fee (Advance)', amount: 900, incomeDate: '2083-07-05' },
    'invoices/old': { studentId: 's1', invoiceDate: '2083-05-12', billingMonth: '2083-05', totalAmount: 500, lines: [] },
    'financePayments/receipt': { invoiceId: 'old', amount: 100, paymentDate: '2083-07-03' },
  });
  const summary = await calculate(db, '28', { paymentDate: '2083-07-04' });
  assert.equal(summary.totalAmount, 1000);
  assert.equal(summary.paidThroughDate, 100);
  assert.equal(summary.availableAdvance, 200);
  const id = await generate(db, '28', { invoiceDate: '2083-07-04' });
  const invoice = db.records.get(`invoices/${id}`);
  assert.equal(invoice.billingMonth, '2083-06');
  assert.equal(invoice.billingDate, '2083-06-28');
  assert.equal(invoice.totalAmount, 1000);
  assert.equal(invoice.paidAmount, 200);
  assert.equal(invoice.dueAmount, 800);
  assert.equal(db.records.get('financeIncome/future').appliedAmount, undefined);
});

test('edited session dates and excluded activities save exactly the selected charges and leave the rest unbilled', async () => {
  const db = database({
    'enrollments/e1': enrollment,
    'enrollments/e2': { ...enrollment, activityId: 'a2', countedMonthly: true },
    'attendances/first': attendance('2083-06-02'),
    'attendances/skipped': attendance('2083-06-03'),
    'attendances/last': attendance('2083-06-04'),
  });
  const selection = {
    e1: { included: true, months: [], attendanceDates: ['2083-06-04', '2083-06-02'] },
    e2: { included: false, months: ['2083-06'], attendanceDates: [] },
  };
  const summary = await calculate(db, '12', { selection });
  assert.equal(summary.totalAmount, 200);
  assert.equal(summary.lines[0].takenSessions, 3);
  assert.equal(summary.lines[0].attendedSessions, 2);
  const id = await generate(db, '12', { selection });
  const invoice = db.records.get(`invoices/${id}`);
  assert.equal(invoice.lines.length, 1);
  assert.equal(invoice.totalAmount, 200);
  assert.deepEqual([...invoice.lines[0].attendanceIds], ['first', 'last']);
  assert.deepEqual([...invoice.lines[0].attendanceDates], ['2083-06-02', '2083-06-04']);
  const remaining = await calculate(db);
  assert.equal(remaining.totalAmount, 1100);
  assert.deepEqual([...remaining.lines[0].attendanceIds], ['skipped']);
});

test('stale selections are rejected if a chosen charge was billed, removed or falls outside the period', async () => {
  for (const scenario of ['already-billed', 'removed', 'outside-period', 'missing-enrollment']) {
    const db = database({ 'enrollments/e1': enrollment, 'attendances/first': attendance('2083-06-02') });
    const selection = { e1: { included: true, months: [], attendanceDates: ['2083-06-02'] } };
    if (scenario === 'already-billed') await generate(db);
    if (scenario === 'removed') db.records.delete('attendances/first');
    if (scenario === 'outside-period') selection.e1.attendanceDates = ['2083-07-01'];
    if (scenario === 'missing-enrollment') db.records.delete('enrollments/e1');
    const countBefore = [...db.records.keys()].filter((key) => key.startsWith('invoices/')).length;
    await assert.rejects(generate(db, '12', { selection }), /Selected charges have changed/);
    assert.equal([...db.records.keys()].filter((key) => key.startsWith('invoices/')).length, countBefore);
  }
});

test('explicit selections do not silently add attendance recorded after preview or charge duplicated selections', async () => {
  const db = database({ 'enrollments/e1': enrollment, 'attendances/first': attendance('2083-06-02') });
  const { defaultBillingSelection } = load('src/features/finance/services/billing-selection.service.ts', {});
  const selection = defaultBillingSelection(await calculate(db));
  selection.e1.attendanceDates.push('2083-06-02');
  db.records.set('attendances/added', attendance('2083-06-03'));
  const id = await generate(db, '12', { selection });
  assert.equal(db.records.get(`invoices/${id}`).totalAmount, 100);
  assert.equal((await calculate(db)).totalAmount, 100);
});

test('deselecting all charges updates totals to zero and prevents an empty invoice', async () => {
  const db = database({ 'enrollments/e1': { ...enrollment, countedMonthly: true } });
  for (const selection of [{}, { e1: { included: true, months: [], attendanceDates: [] } }]) {
    const summary = await calculate(db, '12', { selection });
    assert.equal(summary.totalAmount, 0);
    assert.equal(summary.monthlyFeeTotal, 0);
    assert.equal(summary.sessionFeeTotal, 0);
    await assert.rejects(generate(db, '12', { selection }), /no new monthly fees/i);
  }
  assert.equal((await calculate(db)).totalAmount, 1000);
});

test('charge editor controls change the chosen months, session quantity and included activities', async () => {
  const Editor = load('src/features/finance/components/BillingChargeEditor.tsx', {}).default;
  const { defaultBillingSelection, applyBillingSelection } = load('src/features/finance/services/billing-selection.service.ts', {});
  const db = database({
    'enrollments/e1': enrollment,
    'enrollments/e2': { ...enrollment, activityName: 'Art', activityId: 'a2', countedMonthly: true },
    'attendances/first': attendance('2083-06-02'),
    'attendances/second': attendance('2083-06-03'),
  });
  const summary = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', { billingDate: '2083-07-04', startMonth: '2083-06', months: 2 });
  let selection = defaultBillingSelection(summary);
  function inputs() {
    const tree = Editor({ summary, selection, onChange: (value) => { selection = value; }, disabled: false });
    const found = [];
    const visit = (node) => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== 'object') return;
      if (node.type === 'input') found.push(node);
      visit(node.props?.children);
    };
    visit(tree);
    return found;
  }
  assert.equal(inputs().find((node) => node.props['aria-label'] === 'Music total for this invoice').props.value, 200);
  inputs().find((node) => node.props['aria-label'] === 'Music sessions to bill').props.onChange({ target: { value: '1' } });
  assert.equal(inputs().find((node) => node.props['aria-label'] === 'Music total for this invoice').props.value, 100);
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 2100);
  // The final checkbox is the last monthly charge (2083-07).
  inputs().at(-1).props.onChange({ target: { checked: false } });
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 1100);
  inputs()[0].props.onChange({ target: { checked: false } });
  assert.equal(applyBillingSelection(summary, selection).totalAmount, 1000);
  const html = require('react-dom/server').renderToStaticMarkup(require('react').createElement(Editor, {
    summary, selection, onChange: () => {}, disabled: false,
  }));
  assert.match(html, /Choose charges for this invoice/);
  assert.match(html, /Choose session dates/);
  assert.match(html, /Kartik/);
});

test('generated invoices store activity references and keep charges fixed across renames', async () => {
  const db = database({
    'activities/a1': { activityName: 'Correct Name', activityCode: 'AC1', feePerSession: 999 },
    'enrollments/e1': { ...enrollment, activityName: 'Typo' },
    'attendances/r1': attendance('2083-06-02'),
  });
  const summary = await calculate(db);
  assert.equal(summary.lines[0].activityName, 'Correct Name');
  assert.equal(summary.totalAmount, 100);
  const id = await generate(db);
  const stored = db.records.get(`invoices/${id}`);
  assert.equal(stored.lines[0].activityId, 'a1');
  assert.equal(stored.lines[0].activityName, undefined);
  assert.equal(stored.lines[0].activityCode, undefined);
  db.records.set('activities/a1', { activityName: 'Renamed Again', activityCode: 'AC1', feePerSession: 5000 });
  const invoice = await db.invoices.getInvoiceById(id);
  assert.equal(invoice.lines[0].activityName, 'Renamed Again');
  assert.equal(invoice.lines[0].sessionFee, 100);
  assert.equal(invoice.totalAmount, 100);
  assert.equal((await calculate(db)).totalAmount, 0);
});


test('unbilled count excludes monthly enrollments that had not started by the cutoff', async () => {
  const db = database({ 'enrollments/e1': { ...enrollment, countedMonthly: true, enrollmentDate: '2083-07-01' } });
  const data = await db.fees.loadBillingPreviewData();
  const bills = await db.fees.calculateAllStudentMonthlyFees('2083-06', options(), data);
  assert.equal(bills.filter((bill) => bill.totalAmount > 0).length, 0);
  assert.equal((await calculate(db)).totalAmount, 0, 'normal billing must agree with the preview');
});

test('monthly billing never includes months before the enrollment began', async () => {
  const db = database({ 'enrollments/e1': { ...enrollment, countedMonthly: true, enrollmentDate: '2083-06-10' } });
  const summary = await calculate(db, '12', { startMonth: '2083-04', months: 3 });
  assert.equal(summary.totalAmount, 1000);
  assert.deepEqual([...summary.lines[0].billedMonths], ['2083-06']);
});


test('unbilled preview counts unique current students and includes complete billing months', async () => {
  const db = database({
    'students/s1': { fullName: 'Latest Name', studentCode: 'LATEST', status: 'Active' },
    'students/s6': { fullName: 'Other Student', studentCode: 'ST6', status: 'Active' },
    'enrollments/e1': enrollment,
    'enrollments/e2': { ...enrollment, activityId: 'a2', countedMonthly: true },
    'enrollments/paid': { ...enrollment, studentId: 's2' },
    'enrollments/notStarted': { ...enrollment, studentId: 's3', countedMonthly: true, enrollmentDate: '2083-07-01' },
    'enrollments/deleted': { ...enrollment, studentId: 's4', countedMonthly: true, deletedAt: 'deleted' },
    'enrollments/inactive': { ...enrollment, studentId: 's5', countedMonthly: true, status: 'Inactive' },
    'enrollments/other': { ...enrollment, studentId: 's6', countedMonthly: true },
    'attendances/before': attendance('2083-06-09'),
    'attendances/from': attendance('2083-06-10'),
    'attendances/to': attendance('2083-06-20'),
    'attendances/after': attendance('2083-06-21'),
    'attendances/absent': attendance('2083-06-15', { status: 'Absent' }),
    'attendances/duplicate': attendance('2083-06-10'),
    'attendances/billed': attendance('2083-06-10', { studentId: 's2', enrollmentId: 'paid' }),
    'invoices/paid': { studentId: 's2', status: 'Unpaid', lines: [{ enrollmentId: 'paid', attendanceDates: ['2083-06-10'] }] },
  });
  const data = await db.fees.loadBillingPreviewData();
  const reads = db.readCount;
  const bills = await db.unbilled.calculateUnbilledBills(data, '2083-06-10', '2083-06-20');
  assert.deepEqual(Array.from(bills, (bill) => bill.studentId).sort(), ['s1', 's6']);
  assert.equal(bills.find((bill) => bill.studentId === 's1').studentName, 'Latest Name');
  assert.equal(bills.find((bill) => bill.studentId === 's1').studentCode, 'LATEST');
  assert.equal(new Set(bills.map((bill) => bill.studentId)).size, bills.length);
  assert.equal(bills.reduce((total, bill) => total + bill.totalAmount, 0), 2400);
  for (const bill of bills) assert.equal(bill.totalAmount, bill.lines.reduce((sum, line) => sum + line.calculatedAmount, 0));
  const sessions = bills.find((bill) => bill.studentId === 's1').lines.find((line) => !line.countedMonthly);
  assert.deepEqual([...sessions.attendanceDates], ['2083-06-09', '2083-06-10', '2083-06-20', '2083-06-21']);
  const sameDay = await db.unbilled.calculateUnbilledBills(data, '2083-06-20', '2083-06-20');
  assert.equal(sameDay.find((bill) => bill.studentId === 's1').totalAmount, 1400);
  assert.equal(db.readCount, reads, 'changing dates must use the current snapshot without database queries');
  await assert.rejects(db.unbilled.calculateUnbilledBills(data, '2083-06-20', '2083-06-10'), /valid from and to/);
});

test('unbilled preview updates when invoices, enrollments or attendance change and unsubscribes cleanly', async () => {
  const db = database({ 'students/s1': { fullName: 'Latest Name', studentCode: 'ST1', status: 'Active' }, 'enrollments/e1': enrollment, 'attendances/a1': attendance('2083-06-12') });
  let source;
  const errors = [];
  const stop = db.fees.subscribeBillingPreviewData((data) => { source = data; }, (error) => errors.push(error));
  await new Promise(setImmediate);
  assert(source);
  assert.equal(db.listenerCount, 5);
  const bills = () => db.unbilled.calculateUnbilledBills(source, '2083-06-10', '2083-06-20');
  assert.equal((await bills()).length, 1);
  db.records.set('invoices/new', { studentId: 's1', status: 'Unpaid', lines: [{ enrollmentId: 'e1', attendanceDates: ['2083-06-12'] }] });
  await db.notify('invoices');
  assert.equal((await bills()).length, 0, 'a newly generated unpaid invoice removes reserved charges');
  db.records.set('invoices/new', { ...db.records.get('invoices/new'), status: 'Cancelled' });
  await db.notify('invoices');
  assert.equal((await bills()).length, 1, 'cancellation releases the reserved charge');
  db.records.set('attendances/a1', { ...db.records.get('attendances/a1'), deletedAt: 'deleted' });
  await db.notify('attendances');
  assert.equal((await bills()).length, 0);
  db.records.set('enrollments/e1', { ...enrollment, countedMonthly: true });
  await db.notify('enrollments');
  assert.equal((await bills()).length, 1);
  db.records.set('students/s1', { fullName: 'Renamed Student', studentCode: 'ST1', status: 'Active' });
  await db.notify('students');
  assert.equal((await bills())[0].studentName, 'Renamed Student');
  db.records.set('students/s1', { fullName: 'Renamed Student', status: 'Inactive' });
  await db.notify('students');
  assert.equal((await bills()).length, 0, 'the count follows the current active student list');
  assert.equal(errors.length, 0);
  stop();
  assert.equal(db.listenerCount, 0);
  const last = source;
  await db.notify();
  assert.equal(source, last);
});


test('month-end and days 1–4 of the next month resolve to the same complete billing month', () => {
  const db = database();
  const resolve = db.unbilled.resolveUnbilledBillingPeriod;
  const lastDay = db.fees.getDaysInBsMonth(2083, 6);
  for (const day of [28, 29, 30, 31, 32].filter((day) => day <= lastDay)) {
    const period = resolve(`2083-06-${day}`, '2083-07-04');
    assert.equal(period.startDate, '2083-06-01');
    assert.equal(period.endDate, `2083-06-${lastDay}`);
  }
  for (const day of [1, 2, 3, 4]) {
    const date = `2083-07-0${day}`;
    assert.equal(resolve(date, date).endMonth, '2083-06');
  }
  assert.equal(resolve('2083-07-05', '2083-07-05').endMonth, '2083-07');
  assert.equal(resolve('2083-01-01', '2083-01-04').startMonth, '2082-12');
  assert.equal(resolve('2083-01-01', '2083-01-04').endDate, `2082-12-${db.fees.getDaysInBsMonth(2082, 12)}`);
});

test('closing billing runs include early-month attendance and exclude the next month', async () => {
  const db = database({
    'students/s1': { fullName: 'Current Student', studentCode: 'ST1', status: 'Active' },
    'enrollments/e1': enrollment,
    'attendances/early': attendance('2083-06-02'),
    'attendances/late': attendance('2083-06-28'),
    'attendances/next': attendance('2083-07-02'),
  });
  const data = await db.fees.loadBillingPreviewData();
  for (const [from, to] of [['2083-06-28', '2083-07-04'], ['2083-07-01', '2083-07-04'], ['2083-06-28', '2083-06-29']]) {
    const bills = await db.unbilled.calculateUnbilledBills(data, from, to);
    assert.equal(bills.length, 1);
    assert.equal(bills[0].totalAmount, 200);
    assert.deepEqual([...bills[0].lines[0].attendanceDates], ['2083-06-02', '2083-06-28']);
    assert.equal(bills[0].month, '2083-06');
  }
  const id = await db.invoices.createInvoiceFromStudentFee('s1', '2083-06', { invoiceDate: '2083-07-04', billingDate: `2083-06-${db.fees.getDaysInBsMonth(2083, 6)}` });
  assert.equal(db.records.get(`invoices/${id}`).totalAmount, 200);
  const refreshed = await db.fees.loadBillingPreviewData();
  assert.equal((await db.unbilled.calculateUnbilledBills(refreshed, '2083-06-28', '2083-07-04')).length, 0);
});

test('monthly preview excludes deleted, inactive and missing students even with active enrollments', async () => {
  const db = database({
    'students/s1': { fullName: 'Active', studentCode: 'ST1', status: 'Active' },
    'students/inactive': { fullName: 'Inactive', status: 'Inactive' },
    'students/deleted': { fullName: 'Deleted', status: 'Active', deletedAt: 'deleted' },
    'enrollments/e1': { ...enrollment, countedMonthly: true },
    ...Object.fromEntries(['inactive', 'deleted', 'missing'].map((studentId) => [`enrollments/${studentId}`, { ...enrollment, studentId, countedMonthly: true }])),
  });
  const data = await db.fees.loadBillingPreviewData();
  const bills = await db.unbilled.calculateUnbilledBills(data, '2083-06-28', '2083-07-04');
  assert.deepEqual(Array.from(bills, (bill) => bill.studentId), ['s1']);
});

test('billing roster reconciles 69 students minus 2 billed as 67 missing, including 6 without calculated fees', async () => {
  const records = {};
  for (let index = 0; index < 69; index++) {
    const studentId = `student-${index}`;
    records[`students/${studentId}`] = { fullName: `Student ${index}`, studentCode: `ST${index}`, status: 'Active' };
    if (index < 63) records[`enrollments/enrollment-${index}`] = { ...enrollment, studentId, countedMonthly: true };
  }
  for (let index = 0; index < 2; index++) {
    records[`invoices/bill-${index}`] = {
      studentId: `student-${index}`, status: 'Unpaid', invoiceDate: '2083-07-04', billingMonth: '2083-06',
      lines: [{ enrollmentId: `enrollment-${index}`, countedMonthly: true, billedMonths: ['2083-06'] }],
    };
  }
  const db = database(records);
  const data = await db.fees.loadBillingPreviewData();
  const report = await db.unbilled.calculateBillingRoster(data, '2083-06-28', '2083-07-04');
  assert.equal(report.totalStudents, 69);
  assert.equal(report.generatedStudents, 2);
  assert.equal(report.pending.length, 67);
  assert.equal(report.readyCount, 61);
  assert.equal(report.reviewCount, 6);
  assert.equal(report.totalAmount, 61000);
  assert.equal(report.totalStudents, report.generatedStudents + report.pending.length);
  assert.equal(report.pending.length, report.readyCount + report.reviewCount);
  const review = report.pending.filter((entry) => !entry.summary);
  assert(review.every((entry) => entry.reason === 'No active enrollment.'));
  assert.equal(new Set(report.pending.map((entry) => entry.student.id)).size, 67);
});

test('roster counts billed students once using invoice dates rather than charge months', async () => {
  const db = database({
    ...Object.fromEntries(['s1', 's2', 's3', 's4'].map((id) => [`students/${id}`, { fullName: id, studentCode: id, status: 'Active' }])),
    'invoices/first': { studentId: 's1', status: 'Paid', billingMonth: '2083-07', invoiceDate: '2083-07-04', lines: [{ billedMonths: ['2083-06'] }] },
    'invoices/duplicate': { studentId: 's1', billingMonth: '2083-06', status: 'Unpaid' },
    'invoices/cancelled': { studentId: 's2', billingMonth: '2083-06', status: 'Cancelled' },
    'invoices/deleted': { studentId: 's3', billingMonth: '2083-06', status: 'Paid', deletedAt: 'deleted' },
    'invoices/otherMonth': { studentId: 's4', billingMonth: '2083-07', status: 'Paid' },
  });
  const data = await db.fees.loadBillingPreviewData();
  const report = await db.unbilled.calculateBillingRoster(data, '2083-06-28', '2083-07-04');
  assert.equal(report.totalStudents, 4);
  assert.equal(report.generatedStudents, 1);
  assert.equal(report.pending.length, 3);
  assert.deepEqual(Array.from(report.pending, (entry) => entry.student.id), ['s2', 's3', 's4']);
  const multi = await db.unbilled.calculateBillingRoster(data, '2083-06-28', '2083-07-28');
  assert.equal(multi.generatedStudents, 1);
  const earlier = await db.unbilled.calculateBillingRoster(data, '2083-06-28', '2083-07-03');
  assert.equal(earlier.generatedStudents, 0, 'an invoice after the selected to date must not count');
});

test('roster exposes inactive students and missing fee configuration rather than hiding them from the count', async () => {
  const db = database({
    'students/s1': { fullName: 'Inactive Student', studentCode: 'ST1', status: 'Inactive' },
    'students/s2': { fullName: 'No Fees', studentCode: 'ST2', status: 'Active' },
    'students/s3': { fullName: 'Deleted Student', status: 'Active', deletedAt: 'deleted' },
    'enrollments/e2': { ...enrollment, studentId: 's2', monthlyFee: 0, sessionFee: 0 },
  });
  const data = await db.fees.loadBillingPreviewData();
  const report = await db.unbilled.calculateBillingRoster(data, '2083-06-28', '2083-07-04');
  assert.equal(report.totalStudents, 2);
  assert.equal(report.pending.length, 2);
  assert.equal(report.reviewCount, 2);
  assert.equal(report.pending.find((entry) => entry.student.id === 's1').reason, 'Student is inactive.');
  assert.equal(report.pending.find((entry) => entry.student.id === 's2').reason, 'No fee configured.');
});


test('roster uses inclusive selected invoice dates even for other billing months', async () => {
  const records = Object.fromEntries(['from', 'to', 'before', 'after', 'cancelled', 'deleted', 'missingDate']
    .map((id) => [`students/${id}`, { fullName: id, studentCode: id, status: 'Active' }]));
  for (const [id, date] of [['from', '2083-06-28'], ['to', '2083-07-04'], ['before', '2083-06-27'], ['after', '2083-07-05'], ['cancelled', '2083-07-01'], ['deleted', '2083-07-01']]) {
    records[`invoices/${id}`] = { studentId: id, invoiceDate: date, billingMonth: '2083-05', status: 'Unpaid' };
  }
  records['invoices/duplicate'] = { studentId: 'from', invoiceDate: '2083-07-02', billingMonth: '2083-06', status: 'Paid' };
  records['invoices/cancelled'].status = 'Cancelled';
  records['invoices/deleted'].deletedAt = 'deleted';
  records['invoices/missingDate'] = { studentId: 'missingDate', billingMonth: '2083-06', status: 'Unpaid' };
  const db = database(records);
  const data = await db.fees.loadBillingPreviewData();
  const report = await db.unbilled.calculateBillingRoster(data, '2083-06-28', '2083-07-04');
  assert.equal(report.totalStudents, 7);
  assert.equal(report.generatedStudents, 2);
  assert.equal(report.pending.length, 5);
  assert.deepEqual(Array.from(report.pending, (item) => item.student.id).sort(), ['after', 'before', 'cancelled', 'deleted', 'missingDate']);
  const singleDay = await db.unbilled.calculateBillingRoster(data, '2083-07-04', '2083-07-04');
  assert.equal(singleDay.generatedStudents, 1);
  assert(!singleDay.pending.some((item) => item.student.id === 'to'));
});

test('manual billing includes selected advance sessions in preview and invoice without rebilling them later', async () => {
  const db = database({
    'enrollments/e1': enrollment,
    'attendances/today': attendance('2083-06-28'),
    'attendances/advance1': attendance('2083-07-02'),
    'attendances/advance2': attendance('2083-07-04'),
    'attendances/afterCutoff': attendance('2083-07-06'),
    'attendances/absent': attendance('2083-07-03', { status: 'Absent' }),
    'financeIncome/futurePayment': { studentId: 's1', category: 'Student Fee (Advance)', amount: 500, incomeDate: '2083-07-02' },
  }, '2083-06-28');
  const period = { billingDate: '2083-07-05', invoiceDate: '2083-06-28', paymentDate: '2083-06-28', startMonth: '2083-06', months: 2, includeFutureAttendance: true };
  const preview = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', period);
  assert.equal(preview.includeFutureAttendance, true);
  assert.equal(preview.totalAmount, 300);
  assert.equal(preview.lines[0].advanceSessions, 2);
  assert.equal(preview.lines[0].takenSessions, 1);
  assert.equal(preview.lines[0].heldSessions, 1);
  assert.equal(preview.availableAdvance, 0, 'future payments must not be pulled into today’s invoice');
  const selection = { e1: { included: true, months: [], attendanceDates: ['2083-06-28', '2083-07-02'] } };
  const selected = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', { ...period, selection });
  assert.equal(selected.totalAmount, 200);
  assert.equal(selected.lines[0].advanceSessions, 1);
  const id = await db.invoices.createInvoiceFromStudentFee('s1', '2083-07', { ...period, selection });
  const invoice = db.records.get(`invoices/${id}`);
  assert.equal(invoice.totalAmount, 200);
  assert.equal(invoice.invoiceDate, '2083-06-28');
  assert.equal(invoice.lines[0].sessionCount, 2);
  assert.equal(invoice.lines[0].advanceSessions, 1);
  assert.equal(invoice.lines[0].attendanceDates.join(','), '2083-06-28,2083-07-02');
  await assert.rejects(db.invoices.createInvoiceFromStudentFee('s1', '2083-07', { ...period, selection }), /already billed|changed/);
  const later = database(Object.fromEntries(db.records), '2083-07-05');
  const remaining = await later.fees.calculateStudentMonthlyFee('s1', '2083-07', { ...period, includeFutureAttendance: false });
  assert.equal(remaining.totalAmount, 100);
  assert.equal(remaining.lines[0].attendanceDates.join(','), '2083-07-04');
});

test('advance billing supports enrollments beginning in a future BS month and preserves monthly rates', async () => {
  for (const countedMonthly of [false, true]) {
    const db = database({
      'enrollments/e1': { ...enrollment, enrollmentDate: '2084-01-01', countedMonthly },
      'attendances/future': attendance('2084-01-02'),
    }, '2083-12-28');
    const period = { billingDate: '2084-01-02', invoiceDate: '2083-12-28', startMonth: '2084-01', includeFutureAttendance: true };
    const summary = await db.fees.calculateStudentMonthlyFee('s1', '2084-01', period);
    assert.equal(summary.totalAmount, countedMonthly ? 1000 : 100);
    assert.equal(summary.lines[0].takenSessions, 0);
    assert.equal(summary.lines[0].heldSessions, 0);
    const id = await db.invoices.createInvoiceFromStudentFee('s1', '2084-01', period);
    assert.equal(db.records.get(`invoices/${id}`).totalAmount, summary.totalAmount);
    assert.equal((await db.fees.calculateStudentMonthlyFee('s1', '2084-01', period)).totalAmount, 0);
  }
});

test('advance invoice quantities show billed sessions without treating them as completed classes', () => {
  const display = load('src/features/finance/components/invoice-document.ts', {});
  const line = { sessionCount: 3, advanceSessions: 2, takenSessions: 1, heldSessions: 1 };
  assert.equal(display.billingLineQuantity(line), '3');
  assert.equal(display.billingLineDetail(line), 'Includes 2 advance classes; class dates not recorded');
  const dates = ['2083-07-04', '2083-06-28', '2083-07-02'];
  const expected = 'Class dates (BS): 2083-06-28, 2083-07-02 (advance), 2083-07-04 (advance)';
  assert.equal(display.billingLineDetail({ ...line, attendanceDates: dates }), expected);
  assert.equal(display.billingLineDetail({ ...line, attendanceDates: dates, advanceAttendanceDates: ['2083-07-02', '2083-07-04'] }), expected, 'preview and saved invoice agree');
  assert.deepEqual(dates, ['2083-07-04', '2083-06-28', '2083-07-02'], 'display does not reorder stored attendance');
});

test('monthly expiration preserves unpaid fees and renewal only charges months actually enrolled', async () => {
  const db = database({
    'enrollments/e1': { ...enrollment, status: 'Inactive', countedMonthly: true, enrollmentMonthBS: '2083-06', enrolledMonthsBS: ['2083-06'] },
    'enrollments/e2': { ...enrollment, status: 'Inactive', enrollmentMonthBS: '2083-06', enrolledMonthsBS: ['2083-06'], activityId: 'a2' },
    'attendances/previous': attendance('2083-06-02', { enrollmentId: 'e2', activityId: 'a2' }),
  });
  assert.equal((await calculate(db)).totalAmount, 1100, 'past monthly and session charges remain billable');
  const missed = await db.fees.calculateStudentMonthlyFee('s1', '2083-07', { billingDate: '2083-07-12' });
  assert.equal(missed.totalAmount, 0, 'no automatic fee for the month without renewal');
  db.records.set('enrollments/e1', { ...db.records.get('enrollments/e1'), status: 'Active', enrollmentMonthBS: '2083-08', enrolledMonthsBS: ['2083-06', '2083-08'] });
  const options = { billingDate: '2083-08-12', startMonth: '2083-06', months: 3 };
  const renewed = await db.fees.calculateStudentMonthlyFee('s1', '2083-08', options);
  assert.equal(renewed.totalAmount, 2100);
  assert.deepEqual([...renewed.lines[0].billedMonths], ['2083-06', '2083-08']);
  await db.invoices.createInvoiceFromStudentFee('s1', '2083-08', options);
  assert.equal((await db.fees.calculateStudentMonthlyFee('s1', '2083-08', options)).totalAmount, 0, 'renewal cannot bill past fees twice');
});
