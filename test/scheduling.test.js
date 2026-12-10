import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, makeProperty } from './helpers.js';

const app = await loadApp();
const { scheduling, store } = app;

store.collections.properties.insert(makeProperty('prop_a', { name: 'Seaside Flat' }));
store.collections.properties.insert(makeProperty('prop_b', { name: 'City Loft' }));

test('availability accounts for existing bookings', () => {
  scheduling.makeBooking({
    propertyId: 'prop_a',
    guestName: 'Maria',
    checkIn: '2026-12-20',
    checkOut: '2026-12-24',
    guests: 2,
    total: 500,
  });

  assert.equal(scheduling.isAvailable('prop_a', '2026-12-22', '2026-12-23'), false);
  assert.equal(scheduling.isAvailable('prop_a', '2026-12-24', '2026-12-27'), true);
  assert.equal(scheduling.isAvailable('prop_b', '2026-12-22', '2026-12-23'), true);
});

test('cancelled bookings do not block availability', () => {
  const booking = scheduling.makeBooking({
    propertyId: 'prop_b',
    guestName: 'Cancelled Guest',
    checkIn: '2026-12-20',
    checkOut: '2026-12-24',
    status: 'cancelled',
  });
  assert.equal(scheduling.isAvailable('prop_b', '2026-12-21', '2026-12-22'), true);
  assert.equal(scheduling.isAvailable('prop_a', '2026-12-21', '2026-12-22'), false);
  assert.ok(booking.id);
});

test('turnover cleaning tasks are generated once per booking', () => {
  const booking = scheduling.makeBooking({
    propertyId: 'prop_a',
    guestName: 'Turnover Guest',
    checkIn: new Date().toISOString().slice(0, 10),
    checkOut: new Date(Date.now() + 86400000 * 2).toISOString().slice(0, 10),
  });

  const before = scheduling.listTasks({ propertyId: 'prop_a' }).length;
  const first = scheduling.generateTurnoverTasks({ propertyId: 'prop_a' });
  const second = scheduling.generateTurnoverTasks({ propertyId: 'prop_a' });
  const after = scheduling.listTasks({ propertyId: 'prop_a' }).length;

  assert.equal(after - before, first.length);
  assert.ok(first.length >= 1);
  assert.equal(second.length, 0);
  const generated = first.find((task) => task.bookingId === booking.id);
  assert.ok(generated);
  assert.equal(generated.type, 'cleaning');
});

test('overlapping tasks are reported as conflicts', () => {
  scheduling.createTask({
    propertyId: 'prop_b',
    type: 'cleaning',
    start: '2027-01-02T10:00:00.000Z',
    durationMinutes: 120,
  });
  scheduling.createTask({
    propertyId: 'prop_b',
    type: 'maintenance',
    start: '2027-01-02T11:00:00.000Z',
    durationMinutes: 60,
  });

  const conflicts = scheduling.detectConflicts({ propertyId: 'prop_b' });
  assert.ok(conflicts.some((conflict) => conflict.type === 'task_overlap'));
});

test('tasks scheduled while a guest is in house are flagged', () => {
  scheduling.makeBooking({
    propertyId: 'prop_b',
    guestName: 'In House Guest',
    checkIn: '2027-02-01',
    checkOut: '2027-02-05',
  });
  scheduling.createTask({
    propertyId: 'prop_b',
    type: 'cleaning',
    start: '2027-02-02T10:00:00.000Z',
    durationMinutes: 60,
  });

  const conflicts = scheduling.detectConflicts({ propertyId: 'prop_b' });
  assert.ok(conflicts.some((conflict) => conflict.type === 'scheduled_during_stay'));
});

test('turnover suggestions mark free slots as available', () => {
  const booking = scheduling.makeBooking({
    propertyId: 'prop_a',
    guestName: 'Suggestion Guest',
    checkIn: '2027-03-10',
    checkOut: '2027-03-12',
  });
  const suggestions = scheduling.suggestTurnoverSlots({ propertyId: 'prop_a', bookingId: booking.id });
  assert.ok(suggestions.length > 0);
  assert.ok(suggestions.every((slot) => typeof slot.available === 'boolean'));
});

test('schedule summary aggregates bookings, tasks and conflicts', () => {
  const summary = scheduling.scheduleSummary({});
  assert.ok(summary.totals.bookings >= 1);
  assert.ok(Array.isArray(summary.conflicts));
  assert.ok(summary.generatedAt);
});

test('overlapping bookings are rejected', () => {
  const first = scheduling.makeBooking({
    propertyId: 'prop_conflict',
    guestName: 'First',
    checkIn: '2027-06-01',
    checkOut: '2027-06-03',
  });
  assert.ok(first.id);

  assert.throws(
    () => scheduling.makeBooking({
      propertyId: 'prop_conflict',
      guestName: 'Second',
      checkIn: '2027-06-02',
      checkOut: '2027-06-05',
    }),
    (error) => error.code === 'booking_conflict' && error.conflicts.length === 1,
  );

  // A stay that starts exactly when the other one ends is fine.
  const adjacent = scheduling.makeBooking({
    propertyId: 'prop_conflict',
    guestName: 'Third',
    checkIn: '2027-06-03',
    checkOut: '2027-06-05',
  });
  assert.ok(adjacent.id);
});

test('an explicit override allows an overlapping booking', () => {
  const booking = scheduling.makeBooking({
    propertyId: 'prop_override',
    guestName: 'First',
    checkIn: '2027-07-01',
    checkOut: '2027-07-04',
  });
  assert.ok(booking.id);

  const forced = scheduling.makeBooking({
    propertyId: 'prop_override',
    guestName: 'Second',
    checkIn: '2027-07-02',
    checkOut: '2027-07-06',
    override: true,
  });
  assert.ok(forced.id);
  assert.equal(scheduling.listBookings({ propertyId: 'prop_override' }).length, 2);
});

test('an invalid date range is rejected', () => {
  assert.throws(
    () => scheduling.makeBooking({
      propertyId: 'prop_bad',
      guestName: 'Backwards',
      checkIn: '2027-08-10',
      checkOut: '2027-08-05',
    }),
    (error) => error.code === 'invalid_date_range',
  );
});

test('turnover suggestions ignore tasks of other properties', () => {
  const booking = scheduling.makeBooking({
    propertyId: 'prop_p1',
    guestName: 'Scoped Guest',
    checkIn: '2027-04-10',
    checkOut: '2027-04-12',
  });

  // A cleaner working on another property must not block this turnover.
  scheduling.createTask({
    propertyId: 'prop_p2',
    type: 'cleaning',
    start: '2027-04-12T11:00:00.000Z',
    durationMinutes: 90,
  });

  const suggestions = scheduling.suggestTurnoverSlots({ propertyId: null, bookingId: booking.id });
  assert.ok(suggestions.length > 0);
  assert.equal(suggestions[0].available, true);
  assert.equal(suggestions[0].reason, 'free');

  // Even a wrong propertyId must not widen the scope.
  const scoped = scheduling.suggestTurnoverSlots({ propertyId: 'prop_p2', bookingId: booking.id });
  assert.equal(scoped[0].available, true);
});
