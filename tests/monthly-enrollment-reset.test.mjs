import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function load(file, mocks = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, Date, console,
    require: (name) => Object.hasOwn(mocks, name) ? mocks[name] : require(name),
  });
  return module.exports;
}
const months = load('../functions/src/shared/enrollment-month.ts');
const NepaliDate = require('nepali-date-converter').default;
function midnight(month, day = 1) {
  const [year, number] = month.split('-').map(Number);
  const ad = new NepaliDate(year, number - 1, day).toJsDate();
  return new Date(`${ad.getFullYear()}-${String(ad.getMonth() + 1).padStart(2, '0')}-${String(ad.getDate()).padStart(2, '0')}T00:00:00+05:45`);
}
function database(initial = {}) {
  const records = new Map(Object.entries(initial));
  let beforeTransaction, failTransaction = 0, transactions = 0;
  const sizes = [];
  const reference = (path) => ({ path, id: path.split('/').at(-1) });
  const snapshot = (ref) => ({ ref, id: ref.id, exists: records.has(ref.path), data: () => records.get(ref.path) });
  const db = {
    doc: reference,
    collection: (name) => {
      let after = '', limit = 0;
      const query = {
        where: (field, op, value) => { assert.equal(field, 'status'); assert.equal(value, 'Active'); return query; },
        orderBy: () => query,
        limit: (value) => { limit = value; return query; },
        startAfter: (value) => { after = value.id; return query; },
        get: async () => {
          const docs = [...records.keys()].filter((key) => key.startsWith(`${name}/`) && records.get(key).status === 'Active')
            .sort().map((key) => snapshot(reference(key))).filter((item) => item.id > after).slice(0, limit);
          return { docs, empty: !docs.length };
        },
      };
      return query;
    },
    runTransaction: async (callback) => {
      await beforeTransaction?.();
      if (++transactions === failTransaction) throw new Error('Transient transaction failure');
      const updates = [];
      const result = await callback({
        getAll: async (...refs) => { assert.equal(updates.length, 0); return refs.map(snapshot); },
        update: (ref, data) => updates.push([ref, data]),
      });
      sizes.push(updates.length);
      for (const [ref, data] of updates) {
        assert.ok(records.has(ref.path), 'never recreate a deleted enrollment');
        records.set(ref.path, { ...records.get(ref.path), ...data });
      }
      return result;
    },
  };
  const service = load('../functions/src/monthly-enrollment-reset.ts', {
    'firebase-admin/firestore': { FieldPath: { documentId: () => '__name__' }, FieldValue: { serverTimestamp: () => 'server-time' }, getFirestore: () => db },
    'firebase-functions/v2/scheduler': { onSchedule: (options, callback) => ({ options, callback }) },
    './database-reset': { DATABASE_RESET_PATH: '_maintenance/databaseReset' },
    './shared/enrollment-month': months,
  });
  return { records, sizes, service, run: (date) => service.resetExpiredEnrollments(db, date),
    race: (callback) => { beforeTransaction = callback; }, fail: (number) => { failTransaction = number; } };
}

test('Nepal midnight changes the month before UTC midnight, including the Nepali new year', () => {
  for (const [previous, next] of [['2083-06', '2083-07'], ['2083-12', '2084-01']]) {
    const boundary = midnight(next);
    assert.equal(months.nepaliMonthAt(new Date(boundary.getTime() - 1)), previous);
    assert.equal(months.nepaliMonthAt(boundary), next);
    assert.equal(boundary.getUTCHours(), 18);
    assert.equal(boundary.getUTCMinutes(), 15);
  }
});

test('monthly reset expires every previous enrollment mode and keeps renewed enrollments and financial history', async () => {
  const fixture = database({
    'enrollments/monthly': { status: 'Active', enrollmentMonthBS: '2083-12', enrolledMonthsBS: ['2083-12'], countedMonthly: true, enrollmentDate: '2083-12-30' },
    'enrollments/session': { status: 'Active', enrollmentMonthBS: '2083-12', enrolledMonthsBS: ['2083-12'], countedMonthly: false, enrollmentDate: '2083-12-30' },
    'enrollments/legacy': { status: 'Active', enrollmentDate: '2080-01-01', monthlyFee: 1000 },
    'enrollments/current': { status: 'Active', enrollmentMonthBS: '2084-01', enrolledMonthsBS: ['2084-01'] },
    'enrollments/inactive': { status: 'Inactive', enrollmentDate: '2083-12-01' },
    'attendances/keep': { status: 'Present', enrollmentId: 'monthly' },
    'invoices/keep': { dueAmount: 1000 },
  });
  assert.equal(await fixture.run(midnight('2084-01')), 3);
  for (const id of ['monthly', 'session', 'legacy']) assert.equal(fixture.records.get(`enrollments/${id}`).status, 'Inactive');
  assert.equal(fixture.records.get('enrollments/current').status, 'Active');
  assert.equal(fixture.records.get('invoices/keep').dueAmount, 1000);
  assert.equal(fixture.records.get('attendances/keep').status, 'Present');
  const legacy = fixture.records.get('enrollments/legacy');
  assert.equal(legacy.legacyActiveThroughMonthBS, '2083-12');
  assert.equal(months.isEnrollmentBillableInMonth(legacy, '2083-11'), true);
  assert.equal(months.isEnrollmentBillableInMonth(legacy, '2084-01'), false);
  assert.equal(await fixture.run(midnight('2084-01')), 0);
  assert.equal(await fixture.run(midnight('2084-01', 2)), 0);
  assert.equal(fixture.service.resetMonthlyEnrollments.options.schedule, '0 0 * * *');
  assert.equal(fixture.service.resetMonthlyEnrollments.options.timeZone, 'Asia/Kathmandu');
});

test('a renewal or deletion racing the reset is re-read before any write', async () => {
  const fixture = database({
    'enrollments/renewed': { status: 'Active', enrollmentMonthBS: '2083-12' },
    'enrollments/deleted': { status: 'Active', enrollmentMonthBS: '2083-12' },
  });
  fixture.race(() => {
    fixture.records.set('enrollments/renewed', { status: 'Active', enrollmentMonthBS: '2084-01' });
    fixture.records.delete('enrollments/deleted');
  });
  assert.equal(await fixture.run(midnight('2084-01')), 0);
  assert.equal(fixture.records.get('enrollments/renewed').status, 'Active');
  assert.equal(fixture.records.has('enrollments/deleted'), false);
});

test('large resets use bounded transactions and recover from a partial failure or missed first-day run', async () => {
  const fixture = database(Object.fromEntries(Array.from({ length: 425 }, (_, i) => [
    `enrollments/${String(i).padStart(4, '0')}`, { status: 'Active', enrollmentMonthBS: '2083-12', enrolledMonthsBS: ['2083-12'] },
  ])));
  fixture.fail(2);
  await assert.rejects(fixture.run(midnight('2084-01')), /Transient/);
  assert.equal([...fixture.records.values()].filter((item) => item.status === 'Inactive').length, 200);
  assert.equal(await fixture.run(midnight('2084-01', 2)), 225);
  assert.ok(fixture.sizes.every((count) => count <= 200));
  assert.ok([...fixture.records.values()].every((item) => item.status === 'Inactive'));
});

test('database maintenance pauses the reset without recreating records', async () => {
  const fixture = database({ '_maintenance/databaseReset': {}, 'enrollments/keep': { status: 'Active', enrollmentMonthBS: '2083-12' } });
  assert.equal(await fixture.run(midnight('2084-01')), 0);
  assert.equal(fixture.records.get('enrollments/keep').status, 'Active');
});

test('renewal preserves enrolled months but never invents fees for months skipped after a reset', () => {
  const expired = { status: 'Inactive', enrollmentDate: '2083-06-25', enrollmentMonthBS: '2083-06', enrolledMonthsBS: ['2083-06'] };
  const renewed = { ...expired, ...months.renewEnrollment(expired, '2083-08') };
  assert.equal(months.enrollmentStatusForMonth(renewed, '2083-08'), 'Active');
  assert.equal(months.enrollmentStatusForMonth(renewed, '2083-09'), 'Inactive');
  assert.equal(months.isEnrollmentBillableInMonth(renewed, '2083-06'), true);
  assert.equal(months.isEnrollmentBillableInMonth(renewed, '2083-07'), false);
  assert.equal(months.isEnrollmentBillableInMonth(renewed, '2083-08'), true);
  assert.equal(months.isEnrollmentBillableInMonth(renewed, '2083-09'), false);
  assert.equal(months.isEnrollmentBillableInMonth({ status: 'Active', enrollmentDate: '2083-07-01' }, '2083-08', '2083-08'), false, 'legacy enrollments cannot acquire a new monthly fee while waiting for the scheduled job');
});
