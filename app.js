'use strict';

/* Duewise business logic stays DOM-free so it can be tested with Node. */
const STORAGE_KEY = 'duewise:data:v1';
const SESSION_KEY = 'duewise:role';
const DEFAULT_CURRENCY = 'INR';
const CURRENCIES = { INR: '₹', USD: '$', EUR: '€', GBP: '£' };
const CATEGORY_COLORS = {
  'Groceries': '#56836a',
  'Food & dining': '#d09258',
  'Transport': '#7189a0',
  'Bills & utilities': '#9b7c91',
  'Shopping': '#b87968',
  'Health': '#6c968e',
  'Entertainment': '#a49259',
  'Other': '#9aa49c'
};

function localISO(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shiftDate(date, amount) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + amount);
  return next;
}

function parseISODate(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

function utcDay(value) {
  const date = value instanceof Date ? value : parseISODate(value);
  if (!date || Number.isNaN(date.getTime())) return null;
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

function daysUntil(dueDate, now = new Date()) {
  const due = utcDay(dueDate);
  const today = utcDay(now);
  return due === null || today === null ? null : due - today;
}

function getLoanStatus(loan, now = new Date()) {
  if (!loan || loan.settled) return 'settled';
  const difference = daysUntil(loan.due, now);
  if (difference === null) return 'upcoming';
  if (difference < 0) return 'overdue';
  if (difference <= 7) return 'dueSoon';
  return 'upcoming';
}

function getOutstanding(loan) {
  if (!loan || loan.settled) return 0;
  const amount = Number(loan.amount);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

function getMonthlyExpenses(records = [], now = new Date()) {
  const month = now.getMonth();
  const year = now.getFullYear();
  return records.reduce((total, record) => {
    if (record.kind !== 'expense') return total;
    const date = parseISODate(record.date);
    if (!date || date.getMonth() !== month || date.getFullYear() !== year) return total;
    const amount = Number(record.amount);
    return total + (Number.isFinite(amount) && amount > 0 ? amount : 0);
  }, 0);
}

function getTotals(records = [], now = new Date()) {
  const loans = records.filter(record => record.kind === 'loan');
  const active = loans.filter(loan => !loan.settled);
  return {
    outstanding: active.reduce((sum, loan) => sum + getOutstanding(loan), 0),
    attention: active.filter(loan => ['overdue', 'dueSoon'].includes(getLoanStatus(loan, now))).reduce((sum, loan) => sum + getOutstanding(loan), 0),
    overdue: active.filter(loan => getLoanStatus(loan, now) === 'overdue').reduce((sum, loan) => sum + getOutstanding(loan), 0),
    monthlyExpenses: getMonthlyExpenses(records, now),
    activeLoans: active.length,
    dueCount: active.filter(loan => ['overdue', 'dueSoon'].includes(getLoanStatus(loan, now))).length,
    settled: loans.filter(loan => loan.settled).reduce((sum, loan) => sum + (Number(loan.amount) || 0), 0)
  };
}

function getCategoryTotals(records = [], now = new Date()) {
  const totals = {};
  records.forEach(record => {
    if (record.kind !== 'expense') return;
    const date = parseISODate(record.date);
    if (!date || date.getMonth() !== now.getMonth() || date.getFullYear() !== now.getFullYear()) return;
    const amount = Number(record.amount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const category = record.category || 'Other';
    totals[category] = (totals[category] || 0) + amount;
  });
  return totals;
}

function canMutate(role) {
  return role === 'admin';
}

function mutateRecords(records, action, payload, role) {
  const original = Array.isArray(records) ? records : [];
  if (!canMutate(role)) return { ok: false, records: original, error: 'Admin access required.' };
  let next = original.slice();
  if (action === 'save' && payload && payload.record && payload.record.id) {
    const index = next.findIndex(record => record.id === payload.record.id);
    if (index === -1) next.push(payload.record);
    else next[index] = payload.record;
  } else if (action === 'delete' && payload && payload.id) {
    next = next.filter(record => record.id !== payload.id);
  } else if (action === 'settle' && payload && payload.id) {
    next = next.map(record => record.id === payload.id && record.kind === 'loan'
      ? { ...record, settled: true, settledDate: payload.date, updatedAt: payload.updatedAt || record.updatedAt }
      : record);
  } else {
    return { ok: false, records: original, error: 'Invalid record change.' };
  }
  return { ok: true, records: next };
}

function mutateMembers(members, action, payload, role) {
  const original = Array.isArray(members) ? members : [];
  if (!canMutate(role)) return { ok: false, members: original, error: 'Admin access required.' };
  let next = original.slice();
  if (action === 'save' && payload && payload.member && payload.member.id && payload.member.name) {
    const index = next.findIndex(member => member.id === payload.member.id);
    if (index === -1) next.push(payload.member);
    else next[index] = payload.member;
  } else if (action === 'delete' && payload && payload.id) {
    next = next.filter(member => member.id !== payload.id);
  } else {
    return { ok: false, members: original, error: 'Invalid member change.' };
  }
  return { ok: true, members: next };
}

function normalizeData(value) {
  const clean = emptyData();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return clean;
  if (Object.hasOwn(CURRENCIES, value.currency)) clean.currency = value.currency;
  if (typeof value.pin === 'string' && /^\d{4,12}$/.test(value.pin)) clean.pin = value.pin;
  clean.members = Array.isArray(value.members)
    ? value.members.filter(member => member && typeof member.id === 'string' && typeof member.name === 'string' && member.name.trim()).map(member => ({
      id: member.id,
      name: member.name.trim().slice(0, 60),
      phone: typeof member.phone === 'string' ? member.phone.slice(0, 24) : '',
      email: typeof member.email === 'string' ? member.email.slice(0, 100) : '',
      createdAt: typeof member.createdAt === 'string' ? member.createdAt : ''
    }))
    : [];
  clean.records = Array.isArray(value.records)
    ? value.records.filter(record => record && typeof record.id === 'string' && ['loan', 'expense'].includes(record.kind) && Number(record.amount) > 0)
    : [];
  clean.notified = value.notified && typeof value.notified === 'object' && !Array.isArray(value.notified) ? value.notified : {};
  return clean;
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>'"]/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[character]);
}

function emptyData() {
  return {
    version: 2,
    currency: DEFAULT_CURRENCY,
    pin: '',
    members: [],
    records: [],
    notified: {}
  };
}

/* Browser application */
let state;
let pendingAfterUnlock = null;
let pendingConfirmation = null;
let storageWarning = false;

function byId(id) { return document.getElementById(id); }
function icon(name) { return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`; }
function money(value) {
  const currency = state.data.currency;
  try {
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en', {
      style: 'currency', currency, maximumFractionDigits: 0
    }).format(Number(value) || 0);
  } catch (_) {
    return `${CURRENCIES[currency] || ''}${Math.round(Number(value) || 0).toLocaleString()}`;
  }
}
function formatDate(value, withYear = false) {
  const date = parseISODate(value);
  if (!date) return '—';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) }).format(date);
}
function formatActivityDate(value) {
  if (typeof value !== 'string') return 'Recently';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return formatDate(value);
  const today = new Date();
  const yesterday = shiftDate(today, -1);
  if (localISO(date) === localISO(today)) return `Today, ${new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' }).format(date)}`;
  if (localISO(date) === localISO(yesterday)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(date);
}
function memberFor(loan) { return state.data.members.find(member => member.id === loan.memberId); }
function memberName(loan) { const member = memberFor(loan); return member ? member.name : 'Former member'; }
function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0).toUpperCase()).join('') || '?';
}
function hashString(value) {
  return String(value).split('').reduce((hash, character) => ((hash << 5) - hash + character.charCodeAt(0)) | 0, 0);
}
function avatar(name, id) { return `<span class="avatar avatar-${Math.abs(hashString(id || name)) % 5 + 1}">${escapeHTML(initials(name))}</span>`; }
function personCell(loan) {
  const name = memberName(loan);
  return `<div class="person-cell">${avatar(name, loan.memberId)}<div><span class="person-name">${escapeHTML(name)}</span><span class="person-meta">${escapeHTML(loan.note || 'Borrowed money')}</span></div></div>`;
}
function statusLabel(loan) {
  const status = getLoanStatus(loan);
  if (status === 'dueSoon' && daysUntil(loan.due) === 0) return 'Due today';
  return ({ overdue: 'Overdue', dueSoon: 'Due soon', upcoming: 'Upcoming', settled: 'Settled' })[status];
}
function statusPill(loan) { const status = getLoanStatus(loan); return `<span class="status-pill status-${status}">${statusLabel(loan)}</span>`; }
function dueDescription(loan) {
  const days = daysUntil(loan.due);
  if (days === null) return 'Due date unavailable';
  if (days < -1) return `${Math.abs(days)} days overdue`;
  if (days === -1) return '1 day overdue';
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  return `Due in ${days} days`;
}
function sortByDue(records) {
  return records.slice().sort((a, b) => {
    if (Boolean(a.settled) !== Boolean(b.settled)) return a.settled ? 1 : -1;
    return (utcDay(a.due) || Infinity) - (utcDay(b.due) || Infinity);
  });
}
function sortRecent(records) {
  return records.slice().sort((a, b) => String(b.updatedAt || b.date).localeCompare(String(a.updatedAt || a.date)));
}
function emptyRow(columns, title, copy) {
  return `<tr><td colspan="${columns}" class="table-empty"><strong>${escapeHTML(title)}</strong><br><span>${escapeHTML(copy)}</span></td></tr>`;
}

function loadData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyData();
    const stored = JSON.parse(raw);
    // Only untouched demo workspaces are migrated; real user changes are preserved.
    if (stored && stored.demo === true) return normalizeData({ currency: stored.currency });
    return normalizeData(stored);
  } catch (_) {
    storageWarning = true;
    return emptyData();
  }
}
function saveData() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.data));
    return true;
  } catch (_) {
    showToast('This browser could not save your changes. Check storage permissions.', true);
    return false;
  }
}
function isAdmin() { return canMutate(state.role); }
function showToast(message, error = false) {
  if (typeof document === 'undefined') return;
  const toast = document.createElement('div');
  toast.className = `toast${error ? ' error' : ''}`;
  toast.innerHTML = icon(error ? 'info' : 'check');
  const text = document.createElement('span');
  text.textContent = message;
  toast.appendChild(text);
  byId('toast-region').appendChild(toast);
  window.setTimeout(() => toast.remove(), 3800);
}
function openDialog(id) {
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
  const dialog = byId(id);
  if (dialog && !dialog.open) dialog.showModal();
}
function closeDialog(id) { const dialog = byId(id); if (dialog && dialog.open) dialog.close(); }
function formError(id, message) {
  const element = byId(id);
  element.textContent = message || '';
  element.hidden = !message;
}
function confirmChange(title, copy, label, callback) {
  if (!isAdmin()) {
    requireAdmin(() => confirmChange(title, copy, label, callback));
    return;
  }
  byId('confirm-title').textContent = title;
  byId('confirm-copy').textContent = copy;
  byId('confirm-action').textContent = label;
  pendingConfirmation = callback;
  openDialog('confirm-modal');
}
function requireAdmin(afterUnlock) {
  if (isAdmin()) {
    if (typeof afterUnlock === 'function') afterUnlock();
    return true;
  }
  pendingAfterUnlock = typeof afterUnlock === 'function' ? afterUnlock : null;
  const settingUp = !state.data.pin;
  byId('admin-form').reset();
  formError('admin-error', '');
  byId('admin-modal-title').textContent = settingUp ? 'Set up your workspace' : 'Unlock your workspace';
  byId('admin-modal-description').textContent = settingUp
    ? 'Create a private admin PIN before adding people or money records. Your workspace starts empty and stays on this device.'
    : 'Only admins can add members or change amounts and dates. Enter your PIN to continue.';
  byId('admin-pin-label').textContent = settingUp ? 'Create admin PIN' : 'Admin PIN';
  byId('admin-pin').placeholder = settingUp ? 'Choose 4–12 digits' : 'Enter your PIN';
  byId('admin-pin').setAttribute('autocomplete', settingUp ? 'new-password' : 'current-password');
  byId('admin-pin-confirm-field').hidden = !settingUp;
  byId('admin-pin-confirm').required = settingUp;
  byId('admin-submit-label').textContent = settingUp ? 'Create workspace' : 'Unlock admin';
  byId('admin-modal-footnote').textContent = settingUp
    ? 'Use a PIN you can remember. It cannot be recovered if forgotten.'
    : 'Admin access lasts for this browser tab only.';
  openDialog('admin-modal');
  byId('admin-pin').focus({ preventScroll: true });
  return false;
}
function applyRecordMutation(action, payload) {
  const result = mutateRecords(state.data.records, action, payload, state.role);
  if (!result.ok) { requireAdmin(); return false; }
  state.data.records = result.records;
  saveData();
  renderAll();
  return true;
}
function applyMemberMutation(action, payload) {
  const result = mutateMembers(state.data.members, action, payload, state.role);
  if (!result.ok) { requireAdmin(); return false; }
  state.data.members = result.members;
  saveData();
  renderAll();
  return true;
}
function uniqueId(prefix) {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') return `${prefix}-${window.crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const VIEW_COPY = {
  overview: ['YOUR FINANCIAL OVERVIEW', 'Good morning.', 'Here’s what’s happening with your money today.'],
  loans: ['BORROWED MONEY LEDGER', 'Every loan, accounted for.', 'Track amounts, borrowed dates and payback due dates in one place.'],
  expenses: ['YOUR SPENDING', 'Small expenses. Clear picture.', 'Understand where your money goes, one simple record at a time.'],
  people: ['MEMBER DIRECTORY', 'People come first.', 'Manage the people behind your borrowed-money records.'],
  reminders: ['PAYBACK REMINDERS', 'A nudge, right on time.', 'See what’s due and share a friendly reminder when it matters.']
};

function navigate(view) {
  if (!Object.hasOwn(VIEW_COPY, view)) view = 'overview';
  state.view = view;
  if (window.history && window.history.replaceState) window.history.replaceState(null, '', `#${view}`);
  renderAll();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderAll() {
  const admin = isAdmin();
  document.querySelectorAll('.view').forEach(view => { view.hidden = view.id !== `view-${state.view}`; view.classList.toggle('active', !view.hidden); });
  document.querySelectorAll('[data-view]').forEach(button => {
    const active = button.dataset.view === state.view;
    button.classList.toggle('active', active);
    if (button.classList.contains('nav-item')) {
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
  });
  const copy = VIEW_COPY[state.view].slice();
  if (state.view === 'overview') {
    const hour = new Date().getHours();
    copy[1] = hour < 12 ? 'Good morning.' : hour < 17 ? 'Good afternoon.' : 'Good evening.';
  }
  byId('page-eyebrow').textContent = copy[0];
  byId('page-title').textContent = copy[1];
  byId('page-subtitle').textContent = copy[2];
  byId('topbar-date').textContent = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date());
  const setupRequired = !state.data.pin;
  byId('sidebar-role-title').textContent = setupRequired ? 'Workspace setup' : admin ? 'Admin unlocked' : 'Viewer mode';
  byId('sidebar-role-copy').textContent = setupRequired ? 'Create a PIN to get started' : admin ? 'You can manage all records' : 'Unlock to manage records';
  byId('sidebar-role-button').querySelector('span').textContent = setupRequired ? 'Set up admin' : admin ? 'Admin settings' : 'Unlock admin';
  byId('role-label').textContent = setupRequired ? 'Setup' : admin ? 'Admin' : 'Viewer';
  byId('role-caption').textContent = setupRequired ? 'PIN required' : admin ? 'Full access' : 'Read only';
  byId('role-avatar').textContent = admin ? 'A' : setupRequired ? 'S' : 'V';
  byId('role-button').classList.toggle('is-admin', admin);
  byId('role-button').querySelector('.icon').innerHTML = `<use href="#i-${admin ? 'unlock' : 'lock'}"/>`;
  renderOverview();
  renderLoans();
  renderExpenses();
  renderPeople();
  renderReminders();
  renderNotificationState();
}

function renderOverview() {
  const totals = getTotals(state.data.records);
  const loans = state.data.records.filter(record => record.kind === 'loan');
  const expenses = state.data.records.filter(record => record.kind === 'expense');
  byId('metric-outstanding').textContent = money(totals.outstanding);
  byId('metric-active-loans').textContent = `${totals.activeLoans} active ${totals.activeLoans === 1 ? 'loan' : 'loans'}`;
  byId('metric-due').textContent = money(totals.attention);
  byId('metric-overdue').textContent = totals.overdue ? `${money(totals.overdue)} overdue` : 'No overdue payments';
  byId('metric-due-count').textContent = `${totals.dueCount} due`;
  byId('metric-expenses').textContent = money(totals.monthlyExpenses);
  const monthExpenses = expenses.filter(expense => {
    const date = parseISODate(expense.date);
    const now = new Date();
    return date && date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
  });
  byId('metric-expense-count').textContent = `${monthExpenses.length} ${monthExpenses.length === 1 ? 'expense' : 'expenses'} this month`;
  byId('metric-people').textContent = String(state.data.members.length);
  byId('metric-member-copy').textContent = state.data.members.length ? `${new Set(loans.filter(loan => !loan.settled).map(loan => loan.memberId)).size} with active loans` : 'Add your first member';
  byId('loan-nav-count').textContent = String(totals.activeLoans);
  byId('recent-loans-body').innerHTML = sortRecent(loans).slice(0, 5).map(loan => `<tr><td>${personCell(loan)}</td><td class="date-cell">${formatDate(loan.due)}<small>${dueDescription(loan)}</small></td><td>${statusPill(loan)}</td><td class="align-right amount-cell">${money(loan.amount)}</td></tr>`).join('') || emptyRow(4, 'No borrowed money yet', 'Add a record to start your ledger.');

  const categoryTotals = getCategoryTotals(state.data.records);
  const categories = Object.entries(categoryTotals).sort((a, b) => b[1] - a[1]);
  const expenseTotal = categories.reduce((sum, entry) => sum + entry[1], 0);
  byId('spending-month-label').textContent = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(new Date());
  byId('donut-total').textContent = money(expenseTotal);
  let cursor = 0;
  const segments = categories.map(([category, amount]) => {
    const start = cursor;
    cursor += expenseTotal ? amount / expenseTotal * 100 : 0;
    return `${CATEGORY_COLORS[category] || CATEGORY_COLORS.Other} ${start.toFixed(2)}% ${cursor.toFixed(2)}%`;
  });
  byId('expense-donut').style.background = segments.length ? `conic-gradient(${segments.join(',')})` : 'conic-gradient(#e7ece7 0 100%)';
  byId('category-legend').innerHTML = categories.slice(0, 4).map(([category, amount]) => {
    const color = CATEGORY_COLORS[category] || CATEGORY_COLORS.Other;
    const percent = expenseTotal ? Math.round(amount / expenseTotal * 100) : 0;
    return `<div class="legend-row"><div class="legend-label"><span class="legend-dot" style="background:${color}"></span><span>${escapeHTML(category)}</span></div><strong>${money(amount)}</strong><div class="legend-bar"><span style="width:${percent}%;background:${color}"></span></div></div>`;
  }).join('') || '<p class="person-meta">Add an expense to see your spending breakdown.</p>';

  const upcoming = sortByDue(loans.filter(loan => !loan.settled)).slice(0, 4);
  byId('overview-reminders').innerHTML = upcoming.map(loan => {
    const date = parseISODate(loan.due);
    const status = getLoanStatus(loan);
    return `<div class="compact-reminder"><span class="date-tile ${status}"><strong>${date ? date.getDate() : '—'}</strong><span>${date ? new Intl.DateTimeFormat('en', { month: 'short' }).format(date) : ''}</span></span><div class="compact-reminder-copy"><strong>${escapeHTML(memberName(loan))}</strong><span>${dueDescription(loan)} · ${statusLabel(loan)}</span></div><div class="compact-reminder-amount"><strong>${money(loan.amount)}</strong></div><button class="send-mini" data-action="send-reminder" data-id="${escapeHTML(loan.id)}" aria-label="Send reminder to ${escapeHTML(memberName(loan))}" title="Send reminder">${icon('send')}</button></div>`;
  }).join('') || '<div class="empty-state"><div><strong>No repayments pending</strong><p>You’re all caught up.</p></div></div>';

  const recent = sortRecent(state.data.records).slice(0, 4);
  byId('activity-list').innerHTML = recent.map(record => {
    const loan = record.kind === 'loan';
    const title = loan ? (record.settled ? `<strong>${escapeHTML(memberName(record))}</strong> settled a borrowed-money record` : `Borrowed money recorded for <strong>${escapeHTML(memberName(record))}</strong>`) : `<strong>${escapeHTML(record.title || 'Expense')}</strong> was added to expenses`;
    return `<div class="activity-item"><span class="activity-symbol ${loan ? '' : 'expense'}">${icon(loan ? (record.settled ? 'check' : 'loan') : 'expense')}</span><div class="activity-copy"><p>${title}</p><span>${formatActivityDate(record.updatedAt || record.date)}${loan ? ` · Due ${formatDate(record.due)}` : ` · ${escapeHTML(record.category || 'Other')}`}</span></div><span class="activity-amount">${money(record.amount)}</span></div>`;
  }).join('') || '<div class="empty-state"><div><strong>No activity yet</strong><p>Your latest changes will appear here.</p></div></div>';
}

function renderLoans() {
  const totals = getTotals(state.data.records);
  byId('loans-summary-count').textContent = String(totals.activeLoans);
  byId('loans-summary-total').textContent = money(totals.outstanding);
  byId('loans-settled-total').textContent = money(totals.settled);
  document.querySelectorAll('#loan-filters [data-filter]').forEach(button => button.classList.toggle('active', button.dataset.filter === state.loanFilter));
  const query = state.loanSearch.toLowerCase();
  const loans = sortByDue(state.data.records.filter(record => {
    if (record.kind !== 'loan') return false;
    if (state.loanFilter !== 'all' && getLoanStatus(record) !== state.loanFilter) return false;
    return `${memberName(record)} ${record.note || ''}`.toLowerCase().includes(query);
  }));
  byId('loans-table-body').innerHTML = loans.map(loan => `<tr><td>${personCell(loan)}</td><td class="date-cell">${formatDate(loan.date, true)}</td><td class="date-cell">${formatDate(loan.due, true)}<small>${dueDescription(loan)}</small></td><td>${statusPill(loan)}</td><td class="align-right amount-cell">${money(loan.amount)}</td><td><div class="row-actions"><button class="icon-button" data-action="send-reminder" data-id="${escapeHTML(loan.id)}" title="Send reminder" aria-label="Send reminder to ${escapeHTML(memberName(loan))}">${icon('send')}</button>${!loan.settled ? `<button class="icon-button settle-button" data-action="settle-loan" data-id="${escapeHTML(loan.id)}" title="Mark as settled (admin)" aria-label="Mark ${escapeHTML(memberName(loan))} loan as settled">${icon('check')}</button>` : ''}<button class="icon-button" data-action="edit-loan" data-id="${escapeHTML(loan.id)}" title="Edit record (admin)" aria-label="Edit ${escapeHTML(memberName(loan))} loan">${icon(isAdmin() ? 'edit' : 'lock')}</button></div></td></tr>`).join('') || emptyRow(6, 'No matching records', 'Try another search or add borrowed money.');
}

function renderExpenses() {
  const expenses = sortRecent(state.data.records.filter(record => record.kind === 'expense'));
  byId('expense-summary-label').textContent = `Spent in ${new Intl.DateTimeFormat('en-IN', { month: 'long' }).format(new Date())}`;
  byId('expense-summary-total').textContent = money(getMonthlyExpenses(state.data.records));
  byId('expense-all-total').textContent = money(expenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0));
  const categories = Array.from(new Set([...Object.keys(CATEGORY_COLORS), ...expenses.map(expense => expense.category || 'Other')])).sort();
  byId('expense-category-filter').innerHTML = '<option value="all">All categories</option>' + categories.map(category => `<option value="${escapeHTML(category)}">${escapeHTML(category)}</option>`).join('');
  byId('expense-category-filter').value = categories.includes(state.expenseCategory) ? state.expenseCategory : 'all';
  const query = state.expenseSearch.toLowerCase();
  const filtered = expenses.filter(expense => {
    if (state.expenseCategory !== 'all' && (expense.category || 'Other') !== state.expenseCategory) return false;
    return `${expense.title || ''} ${expense.note || ''} ${expense.category || ''}`.toLowerCase().includes(query);
  });
  byId('expenses-table-body').innerHTML = filtered.map(expense => {
    const category = expense.category || 'Other';
    return `<tr><td><div class="expense-title"><span class="expense-icon">${icon('expense')}</span><div><span class="person-name">${escapeHTML(expense.title || 'Expense')}</span><span class="person-meta">${escapeHTML(expense.note || 'No note')}</span></div></div></td><td><span class="category-cell"><span class="legend-dot" style="background:${CATEGORY_COLORS[category] || CATEGORY_COLORS.Other}"></span>${escapeHTML(category)}</span></td><td class="date-cell">${formatDate(expense.date, true)}</td><td class="align-right amount-cell">${money(expense.amount)}</td><td><div class="row-actions"><button class="icon-button" data-action="edit-expense" data-id="${escapeHTML(expense.id)}" title="Edit expense (admin)" aria-label="Edit ${escapeHTML(expense.title || 'expense')}">${icon(isAdmin() ? 'edit' : 'lock')}</button></div></td></tr>`;
  }).join('') || emptyRow(5, 'No matching expenses', 'Try another search or add an expense.');
}

function renderPeople() {
  const members = state.data.members.slice().sort((a, b) => a.name.localeCompare(b.name));
  byId('people-grid').innerHTML = members.map(member => {
    const loans = state.data.records.filter(record => record.kind === 'loan' && record.memberId === member.id);
    const active = loans.filter(loan => !loan.settled);
    const outstanding = active.reduce((sum, loan) => sum + getOutstanding(loan), 0);
    const firstActive = sortByDue(active)[0];
    return `<article class="person-card"><div class="person-card-head">${avatar(member.name, member.id)}<div class="person-card-identity"><h3>${escapeHTML(member.name)}</h3><span>${loans.length} borrowed-money ${loans.length === 1 ? 'record' : 'records'}</span></div><button class="icon-button" data-action="edit-member" data-id="${escapeHTML(member.id)}" aria-label="Edit ${escapeHTML(member.name)} (admin)" title="Edit member (admin)">${icon(isAdmin() ? 'edit' : 'lock')}</button></div><div class="person-card-stats"><div><span>Outstanding</span><strong>${money(outstanding)}</strong></div><div><span>Active loans</span><strong>${active.length}</strong></div></div><div class="person-card-footer"><span class="contact-copy">${escapeHTML(member.phone || member.email || 'No contact details')}</span>${firstActive ? `<button class="text-button" data-action="send-reminder" data-id="${escapeHTML(firstActive.id)}">Remind ${icon('send')}</button>` : `<button class="text-button" data-action="add-loan-for" data-id="${escapeHTML(member.id)}">Add record ${icon('plus')}</button>`}</div></article>`;
  }).join('') || '<div class="empty-state"><div><strong>No members yet</strong><p>Add a member before recording borrowed money.</p></div></div>';
}

function renderReminders() {
  const active = sortByDue(state.data.records.filter(record => record.kind === 'loan' && !record.settled));
  const attention = active.filter(loan => ['overdue', 'dueSoon'].includes(getLoanStatus(loan)));
  byId('reminder-count').textContent = `${attention.length} need attention`;
  byId('reminder-nav-dot').hidden = attention.length === 0;
  byId('reminders-list').innerHTML = active.map(loan => `<article class="reminder-card ${getLoanStatus(loan)}"><span class="date-tile ${getLoanStatus(loan)}"><strong>${parseISODate(loan.due)?.getDate() || '—'}</strong><span>${parseISODate(loan.due) ? new Intl.DateTimeFormat('en', { month: 'short' }).format(parseISODate(loan.due)) : ''}</span></span><div class="reminder-card-copy"><h3>${escapeHTML(memberName(loan))}</h3><p>${escapeHTML(loan.note || 'Borrowed money')} · Borrowed ${formatDate(loan.date)}</p></div><div class="reminder-card-date"><strong>${dueDescription(loan)}</strong><span>${formatDate(loan.due, true)}</span></div><div class="reminder-card-amount"><strong>${money(loan.amount)}</strong><span>Amount due</span></div><button class="button button-secondary" data-action="send-reminder" data-id="${escapeHTML(loan.id)}">${icon('send')} Send reminder</button></article>`).join('') || '<div class="panel empty-state"><div><strong>No reminders right now</strong><p>Add borrowed money with a due date to see it here.</p></div></div>';
}

function renderNotificationState() {
  const supported = 'Notification' in window;
  const permission = supported ? Notification.permission : 'unsupported';
  const button = byId('enable-reminders');
  const copy = byId('notification-copy');
  button.disabled = !supported || permission === 'denied';
  if (!supported) {
    button.textContent = 'Not supported';
    copy.textContent = 'This browser does not support system notifications. In-app reminders still work.';
  } else if (permission === 'granted') {
    button.textContent = 'Check due alerts';
    button.disabled = false;
    copy.textContent = 'Browser notifications are on. Due-date alerts can appear while Duewise is open.';
  } else if (permission === 'denied') {
    button.textContent = 'Permission blocked';
    copy.textContent = 'Notifications are blocked in your browser settings. In-app reminders still work.';
  } else {
    button.textContent = 'Enable notifications';
    copy.textContent = 'Turn on browser notifications to receive a due-date alert while Duewise is open.';
  }
  byId('notification-indicator').hidden = permission === 'granted' || !getTotals(state.data.records).dueCount;
  byId('notification-button').setAttribute('aria-label', permission === 'granted' ? 'Check due notifications' : 'Enable browser notifications');
}

function buildReminderMessage(loan, member) {
  const name = member ? member.name.split(/\s+/)[0] : 'there';
  return `Hi ${name}, a friendly reminder that ${money(loan.amount)} borrowed on ${formatDate(loan.date, true)} is ${dueDescription(loan).toLowerCase()} (${formatDate(loan.due, true)}). Please let me know once you’ve paid it back. Thank you!`;
}

async function sendReminder(id) {
  const loan = state.data.records.find(record => record.id === id && record.kind === 'loan');
  if (!loan) { showToast('That borrowed-money record no longer exists.', true); return; }
  const member = memberFor(loan);
  const message = buildReminderMessage(loan, member);
  if (member && member.phone && member.phone.replace(/\D/g, '').length >= 7) {
    const url = `https://wa.me/${member.phone.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
    const popup = window.open(url, '_blank', 'noopener,noreferrer');
    if (popup) showToast('WhatsApp opened. Review and send the reminder there.');
    else showToast('Your browser blocked the WhatsApp window. Allow pop-ups and try again.', true);
    return;
  }
  if (member && member.email) {
    window.location.href = `mailto:${member.email}?subject=${encodeURIComponent('Friendly payback reminder')}&body=${encodeURIComponent(message)}`;
    showToast('Your email app should open with the reminder ready to send.');
    return;
  }
  if (navigator.share) {
    try { await navigator.share({ title: 'Payback reminder', text: message }); return; }
    catch (error) { if (error && error.name === 'AbortError') return; }
  }
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(message); showToast('Reminder copied. Paste it into your preferred messaging app.'); return; }
    catch (_) { /* Fall through to useful feedback. */ }
  }
  showToast('Add a phone or email to this member, or use a browser with sharing enabled.', true);
}

function notifyDueLoans(manual = false) {
  if (!('Notification' in window) || Notification.permission !== 'granted') {
    if (manual) showToast('Enable browser notification permission first.', true);
    return false;
  }
  const due = sortByDue(state.data.records.filter(record => record.kind === 'loan' && !record.settled && ['overdue', 'dueSoon'].includes(getLoanStatus(record))));
  if (!due.length) { if (manual) showToast('No repayments are overdue or due within seven days.'); return false; }
  const marker = `${localISO()}:${due.map(loan => loan.id).sort().join(',')}`;
  if (state.data.notified[marker]) { if (manual) showToast('Today’s due alerts have already been shown.'); return false; }
  const names = due.slice(0, 2).map(loan => memberName(loan)).join(', ');
  try {
    new Notification(`${due.length} repayment ${due.length === 1 ? 'reminder' : 'reminders'} · Duewise`, {
      body: `${names}${due.length > 2 ? ` and ${due.length - 2} more` : ''} — open Duewise to review and send a reminder.`,
      icon: 'assets/icon.svg',
      tag: `duewise-${marker}`
    });
    state.data.notified[marker] = new Date().toISOString();
    const keys = Object.keys(state.data.notified);
    if (keys.length > 30) keys.sort().slice(0, keys.length - 30).forEach(key => delete state.data.notified[key]);
    saveData();
    if (manual) showToast('Due notification sent to this device.');
    return true;
  } catch (_) {
    if (manual) showToast('This browser cannot create a desktop notification here. In-app reminders still work.', true);
    return false;
  }
}

async function requestNotifications() {
  if (!('Notification' in window)) { showToast('This browser does not support notifications.', true); return; }
  if (Notification.permission === 'denied') { showToast('Notifications are blocked. Change the site permission in your browser settings.', true); return; }
  if (Notification.permission === 'default') {
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { renderNotificationState(); showToast('Notification permission was not enabled. In-app reminders still work.'); return; }
    } catch (_) { showToast('The browser could not request notification permission.', true); return; }
  }
  renderNotificationState();
  notifyDueLoans(true);
}

function requestLoan(id = '', memberId = '') { requireAdmin(() => openLoanModal(id, memberId)); }
function openLoanModal(id = '', memberId = '') {
  if (!isAdmin()) return;
  if (!state.data.members.length) {
    showToast('Add a member before recording borrowed money.', true);
    openMemberModal();
    return;
  }
  const existing = state.data.records.find(record => record.id === id && record.kind === 'loan');
  byId('loan-form').reset();
  formError('loan-error', '');
  byId('loan-id').value = existing ? existing.id : '';
  byId('loan-modal-title').textContent = existing ? 'Edit borrowed money' : 'Add borrowed money';
  byId('save-loan').textContent = existing ? 'Save changes' : 'Save record';
  byId('delete-loan').hidden = !existing;
  byId('loan-member').innerHTML = state.data.members.slice().sort((a, b) => a.name.localeCompare(b.name)).map(member => `<option value="${escapeHTML(member.id)}">${escapeHTML(member.name)}</option>`).join('');
  byId('loan-member').value = existing ? existing.memberId : (memberId || state.data.members[0].id);
  byId('loan-amount').value = existing ? existing.amount : '';
  byId('loan-date').value = existing ? existing.date : localISO();
  byId('loan-due').value = existing ? existing.due : localISO(shiftDate(new Date(), 7));
  byId('loan-note').value = existing ? existing.note || '' : '';
  byId('loan-currency-symbol').textContent = CURRENCIES[state.data.currency];
  openDialog('loan-modal');
  byId('loan-amount').focus({ preventScroll: true });
}

function requestExpense(id = '') { requireAdmin(() => openExpenseModal(id)); }
function openExpenseModal(id = '') {
  if (!isAdmin()) return;
  const existing = state.data.records.find(record => record.id === id && record.kind === 'expense');
  byId('expense-form').reset();
  formError('expense-error', '');
  byId('expense-id').value = existing ? existing.id : '';
  byId('expense-modal-title').textContent = existing ? 'Edit expense' : 'Add an expense';
  byId('save-expense').textContent = existing ? 'Save changes' : 'Save expense';
  byId('delete-expense').hidden = !existing;
  byId('expense-title').value = existing ? existing.title || '' : '';
  byId('expense-amount').value = existing ? existing.amount : '';
  byId('expense-date').value = existing ? existing.date : localISO();
  byId('expense-category').value = existing ? existing.category || 'Other' : 'Groceries';
  byId('expense-note').value = existing ? existing.note || '' : '';
  byId('expense-currency-symbol').textContent = CURRENCIES[state.data.currency];
  openDialog('expense-modal');
  byId('expense-title').focus({ preventScroll: true });
}

function openMemberModal(id = '') {
  if (!isAdmin()) return;
  const existing = state.data.members.find(member => member.id === id);
  byId('member-form').reset();
  formError('member-error', '');
  byId('member-id').value = existing ? existing.id : '';
  byId('member-modal-title').textContent = existing ? 'Edit member' : 'Add a member';
  byId('delete-member').hidden = !existing;
  byId('member-name').value = existing ? existing.name : '';
  byId('member-phone').value = existing ? existing.phone || '' : '';
  byId('member-email').value = existing ? existing.email || '' : '';
  openDialog('member-modal');
  byId('member-name').focus({ preventScroll: true });
}
function requestMember(id = '') { requireAdmin(() => openMemberModal(id)); }

function openSettings() {
  if (!isAdmin()) { requireAdmin(openSettings); return; }
  byId('settings-form').reset();
  formError('settings-error', '');
  byId('settings-currency').value = state.data.currency;
  openDialog('settings-modal');
}
function deleteRecord(id, kind) {
  const record = state.data.records.find(item => item.id === id && item.kind === kind);
  if (!record) return;
  const title = kind === 'loan' ? 'Delete this borrowed-money record?' : 'Delete this expense?';
  const description = kind === 'loan' ? `${memberName(record)} · ${money(record.amount)}` : `${record.title} · ${money(record.amount)}`;
  confirmChange(title, `${description} will be permanently removed from this device.`, 'Delete record', () => {
    if (applyRecordMutation('delete', { id })) showToast(kind === 'loan' ? 'Borrowed-money record deleted.' : 'Expense deleted.');
  });
}

function bindEvents() {
  document.addEventListener('click', event => {
    const close = event.target.closest('[data-close]');
    if (close) { closeDialog(close.dataset.close); return; }
    const viewButton = event.target.closest('[data-view]');
    if (viewButton) { event.preventDefault(); navigate(viewButton.dataset.view); return; }
    const filter = event.target.closest('[data-filter]');
    if (filter) { state.loanFilter = filter.dataset.filter; renderLoans(); return; }
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const { action, id } = button.dataset;
    if (action === 'add-loan') requestLoan();
    else if (action === 'add-loan-for') requestLoan('', id);
    else if (action === 'edit-loan') requestLoan(id);
    else if (action === 'add-expense') requestExpense();
    else if (action === 'edit-expense') requestExpense(id);
    else if (action === 'add-member') requestMember();
    else if (action === 'edit-member') requestMember(id);
    else if (action === 'send-reminder') sendReminder(id);
    else if (action === 'settle-loan') {
      const loan = state.data.records.find(record => record.id === id && record.kind === 'loan');
      if (loan) confirmChange('Mark this loan as settled?', `${memberName(loan)}’s ${money(loan.amount)} record will move to settled. You can edit it later if needed.`, 'Mark settled', () => {
        if (applyRecordMutation('settle', { id, date: localISO(), updatedAt: new Date().toISOString() })) showToast('Loan marked as settled.');
      });
    }
  });

  byId('role-button').addEventListener('click', () => isAdmin() ? openSettings() : requireAdmin());
  byId('sidebar-role-button').addEventListener('click', () => isAdmin() ? openSettings() : requireAdmin());
  byId('notification-button').addEventListener('click', requestNotifications);
  byId('enable-reminders').addEventListener('click', requestNotifications);
  byId('loan-search').addEventListener('input', event => { state.loanSearch = event.target.value; renderLoans(); });
  byId('expense-search').addEventListener('input', event => { state.expenseSearch = event.target.value; renderExpenses(); });
  byId('expense-category-filter').addEventListener('change', event => { state.expenseCategory = event.target.value; renderExpenses(); });
  document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); }));

  byId('admin-form').addEventListener('submit', event => {
    event.preventDefault();
    const settingUp = !state.data.pin;
    const pin = byId('admin-pin').value;
    if (settingUp) {
      if (!/^\d{4,12}$/.test(pin)) {
        formError('admin-error', 'Choose a PIN containing 4–12 digits.');
        byId('admin-pin').select();
        return;
      }
      if (pin !== byId('admin-pin-confirm').value) {
        formError('admin-error', 'The PIN and confirmation do not match.');
        byId('admin-pin-confirm').select();
        return;
      }
      state.data.pin = pin;
      saveData();
    } else if (pin !== state.data.pin) {
      formError('admin-error', 'That PIN doesn’t match. Please try again.');
      byId('admin-pin').select();
      return;
    }
    state.role = 'admin';
    try { sessionStorage.setItem(SESSION_KEY, 'admin'); } catch (_) { /* Session persistence is optional. */ }
    closeDialog('admin-modal');
    renderAll();
    showToast(settingUp ? 'Your workspace is ready. Add a member to get started.' : 'Admin unlocked. You can now manage records.');
    const next = pendingAfterUnlock;
    pendingAfterUnlock = null;
    if (next) window.setTimeout(next, 80);
  });

  byId('loan-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!isAdmin()) { closeDialog('loan-modal'); requireAdmin(); return; }
    const id = byId('loan-id').value;
    const existing = state.data.records.find(record => record.id === id && record.kind === 'loan');
    const memberId = byId('loan-member').value;
    const amount = Number(byId('loan-amount').value);
    const date = byId('loan-date').value;
    const due = byId('loan-due').value;
    if (!state.data.members.some(member => member.id === memberId)) { formError('loan-error', 'Choose a valid member.'); return; }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000000000) { formError('loan-error', 'Enter a valid amount greater than zero.'); return; }
    if (!parseISODate(date) || !parseISODate(due)) { formError('loan-error', 'Enter valid borrowed and payback dates.'); return; }
    if ((daysUntil(due, parseISODate(date)) ?? -1) < 0) { formError('loan-error', 'The payback date cannot be before the borrowed date.'); return; }
    const now = new Date().toISOString();
    const record = {
      id: existing ? existing.id : uniqueId('loan'), kind: 'loan', memberId,
      amount: Math.round(amount * 100) / 100, date, due,
      note: byId('loan-note').value.trim(), settled: existing ? Boolean(existing.settled) : false,
      settledDate: existing ? existing.settledDate || '' : '', createdAt: existing ? existing.createdAt : now, updatedAt: now
    };
    if (applyRecordMutation('save', { record })) {
      closeDialog('loan-modal');
      showToast(existing ? 'Borrowed-money record updated.' : 'Borrowed money added to your ledger.');
    }
  });

  byId('expense-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!isAdmin()) { closeDialog('expense-modal'); requireAdmin(); return; }
    const id = byId('expense-id').value;
    const existing = state.data.records.find(record => record.id === id && record.kind === 'expense');
    const title = byId('expense-title').value.trim();
    const amount = Number(byId('expense-amount').value);
    const date = byId('expense-date').value;
    if (!title) { formError('expense-error', 'Give this expense a name.'); return; }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000000000) { formError('expense-error', 'Enter a valid amount greater than zero.'); return; }
    if (!parseISODate(date)) { formError('expense-error', 'Enter a valid expense date.'); return; }
    const now = new Date().toISOString();
    const record = {
      id: existing ? existing.id : uniqueId('expense'), kind: 'expense', title,
      amount: Math.round(amount * 100) / 100, date, category: byId('expense-category').value,
      note: byId('expense-note').value.trim(), createdAt: existing ? existing.createdAt : now, updatedAt: now
    };
    if (applyRecordMutation('save', { record })) {
      closeDialog('expense-modal');
      showToast(existing ? 'Expense updated.' : 'Expense added.');
    }
  });

  byId('member-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!isAdmin()) { closeDialog('member-modal'); requireAdmin(); return; }
    const id = byId('member-id').value;
    const existing = state.data.members.find(member => member.id === id);
    const name = byId('member-name').value.trim();
    if (!name) { formError('member-error', 'Enter the member’s name.'); return; }
    if (state.data.members.some(member => member.id !== id && member.name.toLowerCase() === name.toLowerCase())) { formError('member-error', 'A member with this name already exists.'); return; }
    const member = {
      id: existing ? existing.id : uniqueId('member'), name,
      phone: byId('member-phone').value.trim(), email: byId('member-email').value.trim(),
      createdAt: existing ? existing.createdAt : new Date().toISOString()
    };
    if (applyMemberMutation('save', { member })) {
      closeDialog('member-modal');
      showToast(existing ? 'Member updated.' : `${name} added to your people.`);
    }
  });

  byId('delete-loan').addEventListener('click', () => { const id = byId('loan-id').value; closeDialog('loan-modal'); deleteRecord(id, 'loan'); });
  byId('delete-expense').addEventListener('click', () => { const id = byId('expense-id').value; closeDialog('expense-modal'); deleteRecord(id, 'expense'); });
  byId('delete-member').addEventListener('click', () => {
    const id = byId('member-id').value;
    const member = state.data.members.find(item => item.id === id);
    if (!member) return;
    if (state.data.records.some(record => record.kind === 'loan' && record.memberId === id)) {
      formError('member-error', 'This member has borrowed-money records. Delete those records before deleting the member.');
      return;
    }
    closeDialog('member-modal');
    confirmChange('Delete this member?', `${member.name} and their contact details will be removed from this device.`, 'Delete member', () => {
      if (applyMemberMutation('delete', { id })) showToast('Member deleted.');
    });
  });

  byId('settings-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!isAdmin()) { closeDialog('settings-modal'); requireAdmin(); return; }
    const pin = byId('settings-pin').value;
    const confirmation = byId('settings-pin-confirm').value;
    if (pin && !/^\d{4,12}$/.test(pin)) { formError('settings-error', 'Use 4–12 digits for the admin PIN.'); return; }
    if (pin !== confirmation) { formError('settings-error', 'The new PIN and confirmation do not match.'); return; }
    const currency = byId('settings-currency').value;
    if (!Object.hasOwn(CURRENCIES, currency)) { formError('settings-error', 'Choose a supported currency.'); return; }
    state.data.currency = currency;
    if (pin) state.data.pin = pin;
    saveData();
    closeDialog('settings-modal');
    renderAll();
    showToast(pin ? 'Settings saved and admin PIN changed.' : 'Workspace settings saved.');
  });
  byId('admin-logout').addEventListener('click', () => {
    state.role = 'viewer';
    pendingAfterUnlock = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) { /* Session persistence is optional. */ }
    closeDialog('settings-modal');
    renderAll();
    showToast('Admin locked. The workspace is now read only.');
  });
  byId('confirm-action').addEventListener('click', () => {
    const action = pendingConfirmation;
    pendingConfirmation = null;
    closeDialog('confirm-modal');
    if (action) action();
  });
}

function init() {
  let role = 'viewer';
  try { role = sessionStorage.getItem(SESSION_KEY) === 'admin' ? 'admin' : 'viewer'; } catch (_) { /* Use viewer mode. */ }
  state = {
    data: loadData(), role, view: Object.hasOwn(VIEW_COPY, location.hash.slice(1)) ? location.hash.slice(1) : 'overview',
    loanFilter: 'all', loanSearch: '', expenseSearch: '', expenseCategory: 'all'
  };
  saveData();
  bindEvents();
  renderAll();
  if (storageWarning) showToast('Saved data was unavailable, so an empty workspace was opened.', true);
  if (!state.data.pin) requireAdmin();
  if ('Notification' in window && Notification.permission === 'granted') window.setTimeout(() => notifyDueLoans(false), 900);
  window.setInterval(() => notifyDueLoans(false), 15 * 60 * 1000);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    localISO, shiftDate, parseISODate, daysUntil, getLoanStatus, getOutstanding,
    getMonthlyExpenses, getTotals, getCategoryTotals, canMutate, mutateRecords,
    mutateMembers, normalizeData, escapeHTML, emptyData, DEFAULT_CURRENCY
  };
}
