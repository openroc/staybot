import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, makeProperty } from './helpers.js';

const app = await loadApp();
const { accounting, store, scheduling } = app;

store.collections.properties.insert(makeProperty('prop_a', { name: 'Seaside Flat' }));

function daysFromNow(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

test('invoice balance and status update when a payment is recorded', () => {
  const invoice = accounting.createInvoice({
    propertyId: 'prop_a',
    guestName: 'Maria',
    items: [{ label: 'Stay', amount: 400 }, { label: 'Cleaning', amount: 80 }],
    dueDate: daysFromNow(7),
  });

  assert.equal(invoice.amount, 480);
  assert.equal(invoice.balance, 480);
  assert.equal(invoice.status, 'sent');

  const partial = accounting.addPayment(invoice.id, { amount: 200 });
  assert.equal(partial.balance, 280);
  assert.equal(partial.status, 'partial');

  const paid = accounting.addPayment(invoice.id, { amount: 280 });
  assert.equal(paid.balance, 0);
  assert.equal(paid.status, 'paid');
});

test('overdue invoices are flagged and aged', () => {
  accounting.createInvoice({
    propertyId: 'prop_a',
    guestName: 'Lucas',
    items: [{ label: 'Stay', amount: 500 }],
    dueDate: daysFromNow(-9),
  });

  const invoices = accounting.listInvoices({ propertyId: 'prop_a' });
  const overdue = invoices.find((invoice) => invoice.guestName === 'Lucas');
  assert.equal(overdue.status, 'overdue');
  assert.equal(accounting.agingBucket(overdue), '8-30');
});

test('reminders are generated for overdue invoices and are idempotent', () => {
  const created = accounting.generateReminders({ propertyId: 'prop_a' });
  assert.ok(created.length >= 1);
  const reminder = created[0];
  assert.ok(['reminder', 'escalation'].includes(reminder.tier));
  assert.match(reminder.body, /outstanding balance|friendly reminder/i);

  const again = accounting.generateReminders({ propertyId: 'prop_a' });
  assert.equal(again.length, 0);
});

test('a reminder can be marked as sent', () => {
  const reminder = accounting.listReminders({ status: 'draft' })[0];
  const sent = accounting.markReminderSent(reminder.id);
  assert.equal(sent.status, 'sent');
  assert.ok(sent.sentAt);
});

test('summary reports outstanding, overdue and aging buckets', () => {
  const summary = accounting.accountSummary({ propertyId: 'prop_a' });
  assert.ok(summary.totals.outstanding > 0);
  assert.ok(summary.totals.overdue > 0);
  assert.ok(Object.keys(summary.aging).includes('8-30'));
  assert.equal(summary.currency, 'USD');
});

test('reconciliation finds bookings that were never invoiced', () => {
  const booking = scheduling.makeBooking({
    propertyId: 'prop_a',
    guestName: 'Never Invoiced',
    checkIn: daysFromNow(-40).slice(0, 7) + '-01',
    checkOut: daysFromNow(-40).slice(0, 7) + '-03',
    total: 300,
  });

  const month = daysFromNow(-40).slice(0, 7);
  const report = accounting.reconcile({ month, propertyId: 'prop_a' });
  assert.ok(report.bookingsWithoutInvoice.some((item) => item.id === booking.id));
});
