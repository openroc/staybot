import { collections } from '../store.js';
import config from '../config.js';
import { addDays, daysBetween, money, nowIso, todayIso, uid } from '../util.js';
import { listBookings } from './scheduling.js';

/**
 * Accounting follow-up: invoices, payments, aging, and automated reminder drafts.
 * The bot never charges anyone by itself - it prepares and logs follow-ups.
 */

export function computeStatus(invoice, today = todayIso()) {
  if (invoice.status === 'void' || invoice.status === 'draft') return invoice.status;
  const due = Number(invoice.paid || 0) >= Number(invoice.amount || 0) ? 'paid' : 'pending';
  if (due === 'paid') return 'paid';
  if (invoice.dueDate && invoice.dueDate < today) return 'overdue';
  return invoice.status === 'sent' || invoice.status === 'partial' ? invoice.status : 'sent';
}

export function listInvoices({ propertyId = null, status = null, guestName = null } = {}) {
  const today = todayIso();
  return collections.invoices
    .all()
    .map((invoice) => ({ ...invoice, status: computeStatus(invoice, today), balance: balanceOf(invoice) }))
    .filter((invoice) => !propertyId || invoice.propertyId === propertyId)
    .filter((invoice) => !status || invoice.status === status)
    .filter((invoice) => !guestName || (invoice.guestName || '').toLowerCase().includes(String(guestName).toLowerCase()))
    .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
}

export function balanceOf(invoice) {
  return Math.max(0, Number(invoice.amount || 0) - Number(invoice.paid || 0));
}

export function createInvoice({
  propertyId,
  bookingId = null,
  guestName,
  guestEmail = '',
  items = [],
  amount = null,
  dueDate = null,
  currency = config.accounting.currency,
  status = 'sent',
  notes = '',
}) {
  const normalizedItems = items
    .map((item) => ({ label: item.label || 'Charge', amount: Number(item.amount || 0) }))
    .filter((item) => item.amount !== 0);
  const total = amount === null || amount === undefined
    ? normalizedItems.reduce((sum, item) => sum + item.amount, 0)
    : Number(amount);

  const invoice = collections.invoices.insert({
    propertyId,
    bookingId,
    guestName,
    guestEmail,
    items: normalizedItems,
    amount: total,
    paid: 0,
    currency,
    issueDate: todayIso(),
    dueDate: dueDate || addDays(todayIso(), 7),
    status,
    notes,
    createdAt: nowIso(),
  });
  return { ...invoice, status: computeStatus(invoice), balance: balanceOf(invoice) };
}

export function addPayment(invoiceId, { amount, method = 'card', reference = '', note = '' }) {
  const invoice = collections.invoices.byId(invoiceId);
  if (!invoice) return null;
  const value = Number(amount || 0);
  const paid = Number(invoice.paid || 0) + value;

  collections.payments.insert({
    invoiceId,
    amount: value,
    method,
    reference,
    note,
    createdAt: nowIso(),
  });

  const updated = collections.invoices.update(invoiceId, {
    paid,
    status: paid >= Number(invoice.amount || 0) ? 'paid' : 'partial',
  });
  return { ...updated, status: computeStatus(updated), balance: balanceOf(updated) };
}

export function agingBucket(invoice, today = todayIso()) {
  if (balanceOf(invoice) <= 0) return 'paid';
  const due = invoice.dueDate || today;
  const overdueDays = Math.max(0, daysBetween(due, today));
  if (overdueDays === 0) return 'current';
  if (overdueDays <= 7) return '1-7';
  if (overdueDays <= 30) return '8-30';
  if (overdueDays <= 60) return '31-60';
  return '60+';
}

export function accountSummary({ propertyId = null, month = null } = {}) {
  const today = todayIso();
  const invoices = listInvoices({ propertyId });
  const buckets = { current: 0, '1-7': 0, '8-30': 0, '31-60': 0, '60+': 0, paid: 0 };
  let outstanding = 0;
  let overdue = 0;
  let invoiced = 0;

  for (const invoice of invoices) {
    const bucket = agingBucket(invoice, today);
    buckets[bucket] = (buckets[bucket] || 0) + balanceOf(invoice);
    outstanding += balanceOf(invoice);
    invoiced += Number(invoice.amount || 0);
    if (invoice.status === 'overdue') overdue += balanceOf(invoice);
  }

  const payments = collections.payments.all().filter((payment) => {
    if (!propertyId) return true;
    const invoice = collections.invoices.byId(payment.invoiceId);
    return invoice && invoice.propertyId === propertyId;
  });

  const collectedThisMonth = payments
    .filter((payment) => String(payment.createdAt || '').slice(0, 7) === (month || today.slice(0, 7)))
    .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);

  const bookings = listBookings({ propertyId });
  const expectedRevenue = bookings
    .filter((booking) => booking.status !== 'cancelled')
    .filter((booking) => !month || String(booking.checkIn || '').slice(0, 7) === month)
    .reduce((sum, booking) => sum + Number(booking.total || 0), 0);

  return {
    generatedAt: nowIso(),
    currency: config.accounting.currency,
    totals: {
      invoices: invoices.length,
      invoiced: Number(invoiced.toFixed(2)),
      outstanding: Number(outstanding.toFixed(2)),
      overdue: Number(overdue.toFixed(2)),
      collectedThisMonth: Number(collectedThisMonth.toFixed(2)),
      expectedRevenue: Number(expectedRevenue.toFixed(2)),
      collectionRate: invoiced > 0 ? Number(((collectedThisMonth / invoiced) * 100).toFixed(1)) : 0,
    },
    aging: buckets,
    overdueInvoices: invoices.filter((invoice) => invoice.status === 'overdue').map((invoice) => ({
      id: invoice.id,
      guestName: invoice.guestName,
      balance: balanceOf(invoice),
      dueDate: invoice.dueDate,
      daysOverdue: Math.max(0, daysBetween(invoice.dueDate || today, today)),
    })),
  };
}

function reminderDraft(invoice, tier, daysOverdue) {
  const balance = balanceOf(invoice);
  const currency = invoice.currency || config.accounting.currency;
  const property = collections.properties.byId(invoice.propertyId);
  const propertyName = property?.name || invoice.propertyId;
  const reference = invoice.bookingId ? ` (booking ${invoice.bookingId})` : '';

  if (tier === 'escalation') {
    return [
      `Hi ${invoice.guestName || 'there'},`,
      '',
      `A quick note about the outstanding balance of ${money(balance, currency)} for your stay at ${propertyName}${reference}.`,
      `This is now ${daysOverdue} days past the ${invoice.dueDate} due date, so we have to close the account on this reservation.`,
      'Could you settle it today, or reply with the date you will? We are happy to send the invoice again.',
      '',
      'Thank you,',
      `${propertyName} team`,
    ].join('\n');
  }

  return [
    `Hi ${invoice.guestName || 'there'},`,
    '',
    `Hope you enjoyed your stay at ${propertyName}${reference}.`,
    `Just a friendly reminder that ${money(balance, currency)} is still outstanding${invoice.dueDate ? ` (due ${invoice.dueDate})` : ''}.`,
    'You can settle it with the payment link in your booking receipt, or reply here if you have any questions.',
    '',
    'Thank you,',
    `${propertyName} team`,
  ].join('\n');
}

/**
 * Create reminder drafts for unpaid invoices. Idempotent per invoice+tier+day.
 */
export function generateReminders({ propertyId = null, force = false } = {}) {
  const today = todayIso();
  const created = [];
  const existing = collections.reminders.all();

  for (const invoice of listInvoices({ propertyId })) {
    if (invoice.status === 'paid' || invoice.status === 'void' || invoice.status === 'draft') continue;
    if (balanceOf(invoice) <= 0) continue;

    const daysOverdue = Math.max(0, daysBetween(invoice.dueDate || today, today));
    // Never chase a guest before the invoice is actually due.
    if (invoice.dueDate && invoice.dueDate > today) continue;
    if (daysOverdue < config.accounting.reminderDelayDays) continue;

    const tier = daysOverdue >= config.accounting.escalationDays ? 'escalation' : 'reminder';
    const already = existing.find(
      (reminder) =>
        reminder.invoiceId === invoice.id &&
        reminder.tier === tier &&
        (!force || reminder.createdAt?.slice(0, 10) === today),
    );
    if (already) continue;

    const reminder = collections.reminders.insert({
      invoiceId: invoice.id,
      propertyId: invoice.propertyId,
      guestName: invoice.guestName,
      tier,
      daysOverdue,
      amount: balanceOf(invoice),
      currency: invoice.currency || config.accounting.currency,
      channel: 'message',
      status: 'draft',
      body: reminderDraft(invoice, tier, daysOverdue),
      createdAt: nowIso(),
    });
    created.push(reminder);
  }
  return created;
}

export function listReminders({ propertyId = null, status = null } = {}) {
  return collections.reminders
    .all()
    .filter((reminder) => !propertyId || reminder.propertyId === propertyId)
    .filter((reminder) => !status || reminder.status === status)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function markReminderSent(reminderId, { channel = 'message', sentAt = null } = {}) {
  return collections.reminders.update(reminderId, {
    status: 'sent',
    channel,
    sentAt: sentAt || nowIso(),
  });
}

/**
 * Month-end reconciliation: what the bookings say vs what was invoiced vs what was collected.
 */
export function reconcile({ month = todayIso().slice(0, 7), propertyId = null } = {}) {
  const bookings = listBookings({ propertyId }).filter(
    (booking) => booking.status !== 'cancelled' && String(booking.checkIn || '').slice(0, 7) === month,
  );
  const invoices = listInvoices({ propertyId }).filter((invoice) => String(invoice.issueDate || '').slice(0, 7) === month);

  const bookedRevenue = bookings.reduce((sum, booking) => sum + Number(booking.total || 0), 0);
  const invoiced = invoices.reduce((sum, invoice) => sum + Number(invoice.amount || 0), 0);
  const collected = invoices.reduce((sum, invoice) => sum + Number(invoice.paid || 0), 0);

  const missingInvoices = bookings.filter(
    (booking) => !invoices.some((invoice) => invoice.bookingId === booking.id),
  );

  return {
    month,
    propertyId,
    bookedRevenue: Number(bookedRevenue.toFixed(2)),
    invoiced: Number(invoiced.toFixed(2)),
    collected: Number(collected.toFixed(2)),
    outstanding: Number((invoiced - collected).toFixed(2)),
    bookingsWithoutInvoice: missingInvoices.map((booking) => ({
      id: booking.id,
      guestName: booking.guestName,
      checkIn: booking.checkIn,
      total: booking.total,
    })),
  };
}

export { uid };
