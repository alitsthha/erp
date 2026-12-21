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
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const localRequire = (specifier) => {
    if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
    if (specifier.startsWith('.') || specifier.startsWith('@/')) {
      const target = specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) : path.resolve(path.dirname(filename), specifier);
      return load(existsSync(`${target}.ts`) ? `${target}.ts` : target, mocks, cache);
    }
    return require(specifier);
  };
  vm.runInNewContext(code, { module, exports: module.exports, require: localRequire, console, Error, Date, queueMicrotask }, { filename });
  return module.exports;
}

const DELETE = Symbol('delete');
function database(initial, today = '2083-06-20') {
  const records = new Map(Object.entries(initial));
  let sequence = 0;
  const ref = (value) => ({ path: value, id: value.split('/').at(-1) });
  const snapshot = (reference) => ({ id: reference.id, ref: reference, exists: () => records.has(reference.path), data: () => records.get(reference.path) });
  const matches = (data, { field, op, value }) => {
    const actual = data[field];
    if (op === '>=') return actual >= value;
    if (op === '<=') return actual <= value;
    if (op === '<') return actual < value;
    return actual === value;
  };
  const merge = (current, value) => {
    const next = { ...current, ...value };
    for (const key of Object.keys(next)) if (next[key] === DELETE) delete next[key];
    return next;
  };
  const firestore = {
    collection: (_db, ...parts) => ref(parts.join('/')),
    doc: (parent, ...parts) => ref(parts.length ? parts.join('/') : `${parent.path}/generated-${++sequence}`),
    where: (field, op, value) => ({ field, op, value }),
    query: (reference, ...filters) => ({ ...reference, filters: filters.filter((item) => item?.field) }),
    orderBy: () => ({}),
    limit: () => ({}),
    deleteField: () => DELETE,
    serverTimestamp: () => 'server-time',
    getDoc: async (reference) => snapshot(reference),
    getDocs: async (reference) => {
      const docs = [...records.keys()]
        .filter((key) => key.startsWith(`${reference.path}/`) && !key.slice(reference.path.length + 1).includes('/'))
        .filter((key) => (reference.filters ?? []).every((filter) => matches(records.get(key), filter)))
        .map((key) => snapshot(ref(key)));
      return { docs, forEach: (callback) => docs.forEach(callback) };
    },
    addDoc: async (collectionRef, value) => {
      const reference = ref(`${collectionRef.path}/added-${++sequence}`);
      records.set(reference.path, value);
      return reference;
    },
    updateDoc: async (reference, value) => { records.set(reference.path, merge(records.get(reference.path), value)); },
    onSnapshot: () => () => {},
    runTransaction: async (_db, callback) => {
      const mutations = [];
      const result = await callback({
        get: async (reference) => snapshot(reference),
        set: (reference, value, options) => mutations.push(() => records.set(reference.path, options?.merge ? merge(records.get(reference.path), value) : value)),
        update: (reference, value) => mutations.push(() => records.set(reference.path, merge(records.get(reference.path), value))),
      });
      mutations.forEach((mutation) => mutation());
      return result;
    },
  };
  const mocks = { 'firebase/firestore': firestore, '@/firebase/config': { db: {} }, '@/utils/calendar-date': { getKathmanduToday: () => ({ bs: today }) } };
  const cache = new Map();
  return {
    records,
    service: load('src/features/attendance/services/attendance-enrollment.service.ts', mocks, cache),
    fees: load('src/features/finance/services/fee-calculation.service.ts', mocks, cache),
  };
}

const student = { fullName: 'Walk In', studentCode: 'ST9', status: 'Active' };
const present = (date, enrollmentId) => ({ studentId: 's9', studentName: 'Walk In', studentCode: 'ST9', activityId: 'swim', enrollmentId, sessionDateBS: date, sessionDate: date, status: 'Present', sessionFee: 250 });

test('an unenrolled student added to attendance is enrolled and their attended sessions are billed', async () => {
  const db = database({
    'students/s9': student,
    'activities/swim': { activityName: 'Swimming', activityCode: 'SW', countedMonthly: false, feePerSession: 250 },
  });
  for (const date of ['2083-06-03', '2083-06-10']) {
    const link = await db.service.ensureAttendanceEnrollment({ studentId: 's9', studentName: 'Walk In', studentCode: 'ST9', activityId: 'swim', sessionDateBS: date });
    db.records.set(`attendances/${date}`, present(date, link.enrollmentId));
  }

  const enrollments = [...db.records].filter(([key]) => key.startsWith('enrollments/'));
  assert.equal(enrollments.length, 1, 'the same enrollment is reused for later dates');
  const [, enrollment] = enrollments[0];
  assert.equal(enrollment.status, 'Active');
  assert.equal(enrollment.sessionFee, 250);
  assert.deepEqual([...enrollment.enrolledMonthsBS], ['2083-06']);
  assert.equal(enrollment.enrollmentDate, '2083-06-03');

  const summary = await db.fees.calculateStudentMonthlyFee('s9', '2083-06', { billingDate: '2083-06-20', paymentDate: '2083-06-20' });
  assert.equal(summary.lines.length, 1);
  assert.equal(summary.lines[0].attendedSessions, 2);
  assert.equal(summary.lines[0].sessionFee, 250);
  assert.equal(summary.totalAmount, 500);
});

test('an existing inactive enrollment without billing history becomes billable for the attended month', async () => {
  const db = database({
    'students/s9': student,
    'activities/swim': { activityName: 'Swimming', countedMonthly: false, feePerSession: 250 },
    'enrollments/old': { studentId: 's9', activityId: 'swim', enrollmentCode: 'EN0007', enrollmentDate: '2083-06-15', status: 'Inactive', enrolledMonthsBS: [], sessionFee: 300, countedMonthly: false },
  });
  const link = await db.service.ensureAttendanceEnrollment({ studentId: 's9', studentName: 'Walk In', studentCode: 'ST9', activityId: 'swim', sessionDateBS: '2083-06-05' });
  assert.equal(link.enrollmentId, 'old');
  assert.equal(link.sessionFee, 300);
  db.records.set('attendances/a1', present('2083-06-05', 'old'));

  const updated = db.records.get('enrollments/old');
  assert.equal(updated.enrollmentDate, '2083-06-05', 'attendance before the enrollment date would not be billed');
  assert.ok(updated.enrolledMonthsBS.includes('2083-06'));

  const summary = await db.fees.calculateStudentMonthlyFee('s9', '2083-06', { billingDate: '2083-06-20', paymentDate: '2083-06-20' });
  assert.equal(summary.totalAmount, 300);
});

test('attendance saved with a placeholder enrollment id is relinked and billed', async () => {
  const db = database({
    'students/s9': student,
    'activities/swim': { activityName: 'Swimming', countedMonthly: false, feePerSession: 250 },
    'attendances/legacy': present('2083-06-08', 'manual-s9-swim'),
  });
  assert.equal(await db.service.relinkManualAttendance(), 1);
  const record = db.records.get('attendances/legacy');
  assert.ok(!db.service.isManualEnrollmentId(record.enrollmentId));
  assert.ok(db.records.has(`enrollments/${record.enrollmentId}`));

  const summary = await db.fees.calculateStudentMonthlyFee('s9', '2083-06', { billingDate: '2083-06-20', paymentDate: '2083-06-20' });
  assert.equal(summary.totalAmount, 250);
});

test('a student added to a monthly activity is enrolled with the activity monthly fee', async () => {
  const db = database({
    'students/s9': student,
    'activities/club': { activityName: 'Club', countedMonthly: true, feePerMonth: 2000 },
  });
  const link = await db.service.ensureAttendanceEnrollment({ studentId: 's9', studentName: 'Walk In', studentCode: 'ST9', activityId: 'club', sessionDateBS: '2083-06-04' });
  assert.equal(link.sessionFee, 0);
  const enrollment = db.records.get(`enrollments/${link.enrollmentId}`);
  assert.equal(enrollment.countedMonthly, true);
  assert.equal(enrollment.monthlyFee, 2000);
});
