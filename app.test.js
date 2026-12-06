'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = require('./app.js');

const NOW = new Date(2026, 11, 6, 12);
const loan = (overrides = {}) => ({ id: 'loan-1', kind: 'loan', memberId: 'member-1', amount: 1000, date: '2026-12-01', due: '2026-12-06', settled: false, ...overrides });
const expense = (overrides = {}) => ({ id: 'expense-1', kind: 'expense', title: 'Groceries', amount: 250, date: '2026-12-02', category: 'Groceries', ...overrides });

test('local date parsing rejects impossible and malformed dates', () => {
  assert.equal(app.localISO(app.parseISODate('2028-02-29')), '2028-02-29');
  assert.equal(app.parseISODate('2026-02-29'), null);
  assert.equal(app.parseISODate('2026-12-06T10:00:00'), null);
  assert.equal(app.parseISODate('not-a-date'), null);
  assert.equal(app.parseISODate(null), null);
});

test('due-date arithmetic handles boundaries and month rollover', () => {
  assert.equal(app.daysUntil('2026-12-06', NOW), 0);
  assert.equal(app.daysUntil('2026-12-07', NOW), 1);
  assert.equal(app.daysUntil('2026-11-30', NOW), -6);
  assert.equal(app.daysUntil('2027-01-01', NOW), 26);
  assert.equal(app.daysUntil('bad-date', NOW), null);
});

test('loan status distinguishes overdue, due today, due soon, upcoming and settled', () => {
  assert.equal(app.getLoanStatus(loan({ due: '2026-12-05' }), NOW), 'overdue');
  assert.equal(app.getLoanStatus(loan({ due: '2026-12-06' }), NOW), 'dueSoon');
  assert.equal(app.getLoanStatus(loan({ due: '2026-12-13' }), NOW), 'dueSoon');
  assert.equal(app.getLoanStatus(loan({ due: '2026-12-14' }), NOW), 'upcoming');
  assert.equal(app.getLoanStatus(loan({ due: '2026-12-05', settled: true }), NOW), 'settled');
  assert.equal(app.getOutstanding(loan({ amount: 1250.5 })), 1250.5);
  assert.equal(app.getOutstanding(loan({ settled: true })), 0);
});

test('totals use current state and only current-month expenses', () => {
  const records = [
    loan({ id: 'a', amount: 1000, due: '2026-12-04' }),
    loan({ id: 'b', amount: 500, due: '2026-12-08' }),
    loan({ id: 'c', amount: 700, due: '2026-12-30' }),
    loan({ id: 'd', amount: 900, due: '2026-12-01', settled: true }),
    expense({ id: 'e1', amount: 100, date: '2026-12-01' }),
    expense({ id: 'e2', amount: 50, date: '2026-11-30' }),
    expense({ id: 'e3', amount: 25, date: '2025-12-01' })
  ];
  const totals = app.getTotals(records, NOW);
  assert.deepEqual(totals, {
    outstanding: 2200,
    attention: 1500,
    overdue: 1000,
    monthlyExpenses: 100,
    activeLoans: 3,
    dueCount: 2,
    settled: 900
  });
  assert.deepEqual(app.getCategoryTotals(records, NOW), { Groceries: 100 });
});

test('every record mutation is denied to viewers without changing data', () => {
  const original = [loan()];
  for (const [action, payload] of [
    ['save', { record: loan({ amount: 2000 }) }],
    ['delete', { id: 'loan-1' }],
    ['settle', { id: 'loan-1', date: '2026-12-06' }]
  ]) {
    const result = app.mutateRecords(original, action, payload, 'viewer');
    assert.equal(result.ok, false);
    assert.equal(result.records, original);
    assert.equal(original[0].amount, 1000);
    assert.equal(original[0].settled, false);
  }
  assert.equal(app.mutateMembers([], 'save', { member: { id: 'm', name: 'Test' } }, 'viewer').ok, false);
  assert.equal(app.canMutate('admin'), true);
  assert.equal(app.canMutate('viewer'), false);
});

test('admin record mutations add, update, settle and delete immutably', () => {
  const original = [loan()];
  const added = app.mutateRecords(original, 'save', { record: expense({ id: 'new-expense' }) }, 'admin');
  assert.equal(added.ok, true);
  assert.equal(added.records.length, 2);
  assert.equal(original.length, 1);
  const updated = app.mutateRecords(added.records, 'save', { record: loan({ amount: 1500 }) }, 'admin');
  assert.equal(updated.records[0].amount, 1500);
  assert.equal(added.records[0].amount, 1000);
  const settled = app.mutateRecords(updated.records, 'settle', { id: 'loan-1', date: '2026-12-06', updatedAt: '2026-12-06T12:00:00Z' }, 'admin');
  assert.equal(settled.records[0].settled, true);
  assert.equal(settled.records[0].settledDate, '2026-12-06');
  const deleted = app.mutateRecords(settled.records, 'delete', { id: 'new-expense' }, 'admin');
  assert.equal(deleted.records.length, 1);
  assert.equal(app.mutateRecords(original, 'unknown', {}, 'admin').ok, false);
});

test('admin member mutations support add, edit and delete', () => {
  const member = { id: 'member-1', name: 'Asha', phone: '', email: '' };
  const added = app.mutateMembers([], 'save', { member }, 'admin');
  assert.equal(added.members.length, 1);
  const edited = app.mutateMembers(added.members, 'save', { member: { ...member, name: 'Asha Rao' } }, 'admin');
  assert.equal(edited.members[0].name, 'Asha Rao');
  assert.equal(added.members[0].name, 'Asha');
  assert.equal(app.mutateMembers(edited.members, 'delete', { id: member.id }, 'admin').members.length, 0);
});

test('storage normalization survives corrupt shapes and invalid preferences', () => {
  assert.deepEqual(app.normalizeData(null).records, []);
  const clean = app.normalizeData({
    currency: 'BTC', pin: 'abc',
    members: [null, { id: 'm', name: '  Asha  ', phone: 123 }, { id: 'bad' }],
    records: [null, loan(), { id: 'bad', kind: 'loan', amount: -2 }],
    notified: []
  });
  assert.equal(clean.currency, 'INR');
  assert.equal(clean.pin, '');
  assert.equal(clean.members.length, 1);
  assert.equal(clean.members[0].name, 'Asha');
  assert.equal(clean.members[0].phone, '');
  assert.equal(clean.records.length, 1);
  assert.deepEqual(clean.notified, {});
});

test('new workspaces start empty with no preset PIN or financial values', () => {
  const empty = app.emptyData();
  assert.deepEqual(empty, {
    version: 2,
    currency: 'INR',
    pin: '',
    members: [],
    records: [],
    notified: {}
  });
  assert.deepEqual(app.getTotals(empty.records, NOW), {
    outstanding: 0,
    attention: 0,
    overdue: 0,
    monthlyExpenses: 0,
    activeLoans: 0,
    dueCount: 0,
    settled: 0
  });
});

test('user-provided markup is escaped before HTML rendering', () => {
  assert.equal(app.escapeHTML('<img src=x onerror="alert(1)"> & \''), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;');
});

test('PWA manifest, icons and service worker provide an installable offline shell', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.short_name, 'Duewise');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  const sizes = new Set(manifest.icons.map(icon => icon.sizes));
  assert.ok(sizes.has('192x192'));
  assert.ok(sizes.has('512x512'));
  assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable'));
  for (const [file, width] of [['assets/icon-192.png', 192], ['assets/icon-512.png', 512]]) {
    const png = fs.readFileSync(path.join(__dirname, file));
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.equal(png.readUInt32BE(16), width);
    assert.equal(png.readUInt32BE(20), width);
  }
  const worker = fs.readFileSync(path.join(__dirname, 'sw.js'), 'utf8');
  assert.ok(worker.includes('self.registration.scope'));
  assert.ok(worker.includes("request.mode === 'navigate'"));
  assert.ok(worker.includes('duewise-shell-'));
  assert.ok(!worker.includes('localStorage'));
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert.ok(html.includes('rel="manifest"'));
  assert.ok(html.includes('rel="apple-touch-icon"'));
  assert.ok(html.includes("serviceWorker.register('./sw.js'"));
});

test('application source contains no seeded people or preset admin PIN', () => {
  const source = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  for (const forbidden of ['member-arjun', 'member-priya', 'seedData', 'DEMO_PIN', 'Demo PIN', 'demo-pin-hint']) {
    assert.ok(!source.includes(forbidden), `unexpected source value ${forbidden}`);
    assert.ok(!html.includes(forbidden), `unexpected HTML value ${forbidden}`);
  }
});

test('static HTML has unique IDs and all local SVG references resolve', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate HTML IDs');
  const defined = new Set(ids);
  const references = [...html.matchAll(/<use\s+href="#([^"]+)"/g)].map(match => match[1]);
  for (const reference of references) assert.ok(defined.has(reference), `missing SVG symbol ${reference}`);
  assert.ok(html.includes('<main'));
  assert.ok(html.includes('aria-live="polite"'));
});
