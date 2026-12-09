import { collections, initDb } from '../src/store.js';
import { addDays, todayIso } from '../src/util.js';
import { createInvoice, addPayment } from '../src/modules/accounting.js';
import { makeBooking } from '../src/modules/scheduling.js';

/**
 * Seed demo data so the dashboard, chatbot and follow-up flows have something to show.
 * Safe to re-run: collections are cleared first.
 */

initDb();

const today = todayIso();

const properties = [
  {
    id: 'prop_seaside_2b',
    name: 'Seaside 2BR Apartment',
    address: '18 Ocean View Rd, Unit 3B',
    city: 'San Diego',
    timezone: 'America/Los_Angeles',
    checkInTime: '15:00',
    checkOutTime: '11:00',
    cleaningFee: 80,
    maxGuests: 4,
    bedrooms: 2,
    amenities: ['WiFi', 'Kitchen', 'Washer/Dryer', 'Rooftop', 'EV charger'],
    petPolicy: 'no_pets',
    parking: 'Free street parking, one dedicated spot (spot #12).',
    wifiNetwork: 'Seaside2BR',
    wifiPassword: 'seaside-guest-2026',
    houseRules: ['No parties', 'Quiet hours 22:00-08:00', 'No smoking', 'Guests max 4'],
  },
  {
    id: 'prop_city_loft',
    name: 'City Center Loft',
    address: '904 Market St, Loft 12',
    city: 'San Francisco',
    timezone: 'America/Los_Angeles',
    checkInTime: '16:00',
    checkOutTime: '11:00',
    cleaningFee: 120,
    maxGuests: 2,
    bedrooms: 1,
    amenities: ['WiFi', 'Kitchenette', 'Workspace', 'Gym', 'City view'],
    petPolicy: 'pets_allowed_small',
    parking: 'No on-site parking. Paid garage at 200 Powell St (~$25/night).',
    wifiNetwork: 'CityLoft12',
    wifiPassword: 'loft-guest-2026',
    houseRules: ['No parties', 'Quiet hours 23:00-08:00', 'No smoking', 'Maximum 2 guests'],
  },
];

const knowledge = [
  {
    propertyId: 'global',
    question: 'What is your check-in and check-out time?',
    answer: 'Check-in is from 3:00 pm and check-out is by 11:00 am. Early check-in and late check-out can sometimes be arranged - just ask and we will confirm.',
    tags: ['checkin', 'checkout', 'time', 'arrival'],
    intent: 'checkin',
    pinned: true,
  },
  {
    propertyId: 'global',
    question: 'How do I get in when I arrive?',
    answer: 'Your check-in instructions (door code or lockbox code) are sent automatically 24 hours before arrival. If they have not arrived, message us and we will resend them right away.',
    tags: ['access', 'code', 'lockbox', 'arrival'],
    intent: 'checkin',
    pinned: true,
  },
  {
    propertyId: 'global',
    question: 'Is there a cleaning fee?',
    answer: 'There is a one-off cleaning fee that covers linen, towels and the post-stay reset. It is shown in the price breakdown before you book, so there is nothing extra to pay at check-out unless you leave the place unusually dirty.',
    tags: ['cleaning fee', 'housekeeping', 'charge'],
    intent: 'cleaning_fee',
    pinned: true,
  },
  {
    propertyId: 'global',
    question: 'What is your cancellation policy?',
    answer: 'Free cancellation up to 7 days before arrival. Inside 7 days we refund 50% of the stay, and within 24 hours of arrival the booking is non-refundable. If you have a reason, message us - we look at every request individually.',
    tags: ['cancellation', 'policy', 'refund'],
    intent: 'cancellation',
  },
  {
    propertyId: 'global',
    question: 'Can I bring a pet?',
    answer: 'It depends on the property - please tell us which listing you booked and we will confirm the pet policy and any pet fee.',
    tags: ['pet', 'dog', 'cat', 'animal'],
    intent: 'pet_policy',
  },
  {
    propertyId: 'global',
    question: 'What are the house rules?',
    answer: 'The main rules: no parties, no smoking, quiet hours between 22:00 and 08:00, and respect the neighbours. The full list is in your booking confirmation.',
    tags: ['rules', 'quiet', 'smoking', 'party'],
    intent: 'rules',
  },
  {
    propertyId: 'global',
    question: 'Is there parking?',
    answer: 'Parking depends on the property - tell us which listing you are in and we will give you the closest option and the cost.',
    tags: ['parking', 'car', 'garage'],
    intent: 'parking',
  },
  {
    propertyId: 'global',
    question: 'What is the wifi network and password?',
    answer: 'The wifi name and password are in your check-in instructions, and the password is also printed on the wifi card in the living room.',
    tags: ['wifi', 'password', 'internet'],
    intent: 'wifi',
  },
  {
    propertyId: 'global',
    question: 'How do I pay the remaining balance?',
    answer: 'The payment link is in your booking receipt. If you have already paid, the receipt shows the payment date - send us a screenshot and we will confirm it.',
    tags: ['payment', 'invoice', 'balance', 'receipt'],
    intent: 'payment_request',
  },
  {
    propertyId: 'global',
    question: 'Something is broken in the apartment',
    answer: 'Sorry about that. Tell us what is not working and we will send someone to fix it as soon as possible - for urgent issues (no heating, no hot water, a leak, or a lock problem) message us right away and we will prioritise it.',
    tags: ['maintenance', 'broken', 'repair', 'urgent'],
    intent: 'maintenance',
  },
  {
    propertyId: 'global',
    question: 'How do I get there from the airport?',
    answer: 'The easiest option is a rideshare from the airport - it usually takes 15-25 minutes depending on traffic. Tell us your arrival time and we will send the exact route and a pickup pin.',
    tags: ['airport', 'transport', 'directions'],
    intent: 'transit',
  },
  {
    propertyId: 'prop_seaside_2b',
    question: 'What is the wifi network and password at the Seaside apartment?',
    answer: 'Network: Seaside2BR - Password: seaside-guest-2026. The same password is on the card by the router.',
    tags: ['wifi', 'password'],
    intent: 'wifi',
    pinned: true,
  },
  {
    propertyId: 'prop_seaside_2b',
    question: 'Where can I park at the Seaside apartment?',
    answer: 'There is one dedicated street spot (#12) included in your stay, plus free street parking on Ocean View Rd. The garage on 7th St costs $20 per night if you need covered parking.',
    tags: ['parking', 'car'],
    intent: 'parking',
    pinned: true,
  },
  {
    propertyId: 'prop_seaside_2b',
    question: 'Is the Seaside apartment pet friendly?',
    answer: 'The Seaside apartment does not accept pets, so please plan for a pet sitter or a friend to look after them.',
    tags: ['pet', 'dog', 'cat'],
    intent: 'pet_policy',
  },
  {
    propertyId: 'prop_seaside_2b',
    question: 'What time is check-in at the Seaside apartment?',
    answer: 'Check-in is from 3:00 pm (15:00). Your door code is sent automatically 24 hours before arrival - message us if it has not arrived.',
    tags: ['checkin', 'time'],
    intent: 'checkin',
  },
  {
    propertyId: 'prop_seaside_2b',
    question: 'What is the cleaning fee at the Seaside apartment?',
    answer: 'The cleaning fee at the Seaside apartment is $80. It is included in the total price you saw at booking and covers linen, towels and the post-stay reset.',
    tags: ['cleaning fee'],
    intent: 'cleaning_fee',
  },
  {
    propertyId: 'prop_city_loft',
    question: 'What is the wifi network and password at the City Center Loft?',
    answer: 'Network: CityLoft12 - Password: loft-guest-2026.',
    tags: ['wifi', 'password'],
    intent: 'wifi',
    pinned: true,
  },
  {
    propertyId: 'prop_city_loft',
    question: 'Is there parking for the City Center Loft?',
    answer: 'There is no parking at the loft itself. The garage at 200 Powell St is about 5 minutes on foot and costs around $25 per night. The BART station on Powell St is a 2 minute walk.',
    tags: ['parking', 'garage'],
    intent: 'parking',
  },
  {
    propertyId: 'prop_city_loft',
    question: 'Can I bring a dog to the City Center Loft?',
    answer: 'Yes - the City Center Loft welcomes one small pet (up to 12 kg). There is a $50 pet fee per stay, charged after check-in.',
    tags: ['pet', 'dog'],
    intent: 'pet_policy',
  },
  {
    propertyId: 'prop_city_loft',
    question: 'What time is check-in at the City Center Loft?',
    answer: 'Check-in is from 4:00 pm (16:00) because of our cleaning schedule. Your access instructions are sent 24 hours before arrival.',
    tags: ['checkin', 'time'],
    intent: 'checkin',
  },
  {
    propertyId: 'prop_city_loft',
    question: 'Is there a gym and workspace at the City Center Loft?',
    answer: 'Yes - guests have access to the building gym on level 2, and the loft has a dedicated desk with a monitor and fast wifi.',
    tags: ['gym', 'workspace', 'amenities'],
    intent: 'amenities',
  },
];

for (const name of ['properties', 'knowledge', 'bookings', 'conversations', 'messages', 'tasks', 'invoices', 'reminders', 'payments']) {
  collections[name].replaceAll([]);
}

collections.properties.insertMany(properties);
collections.knowledge.insertMany(knowledge);

const bookings = [
  makeBooking({
    propertyId: 'prop_seaside_2b',
    guestName: 'Maria Gonzalez',
    guestEmail: 'maria@example.com',
    checkIn: addDays(today, 3),
    checkOut: addDays(today, 8),
    guests: 3,
    total: 950,
    source: 'airbnb',
  }),
  makeBooking({
    propertyId: 'prop_seaside_2b',
    guestName: 'Tom Berger',
    guestEmail: 'tom@example.com',
    checkIn: addDays(today, 12),
    checkOut: addDays(today, 16),
    guests: 2,
    total: 640,
    source: 'airbnb',
  }),
  makeBooking({
    propertyId: 'prop_city_loft',
    guestName: 'Priya Raman',
    guestEmail: 'priya@example.com',
    checkIn: addDays(today, 1),
    checkOut: addDays(today, 4),
    guests: 1,
    total: 720,
    source: 'airbnb',
  }),
  makeBooking({
    propertyId: 'prop_city_loft',
    guestName: 'Lucas Meyer',
    guestEmail: 'lucas@example.com',
    checkIn: addDays(today, -14),
    checkOut: addDays(today, -10),
    guests: 2,
    total: 880,
    source: 'airbnb',
  }),
];

const overdue = createInvoice({
  propertyId: 'prop_city_loft',
  bookingId: bookings[3].id,
  guestName: 'Lucas Meyer',
  guestEmail: 'lucas@example.com',
  items: [
    { label: 'Stay (4 nights)', amount: 880 },
    { label: 'Cleaning fee', amount: 120 },
    { label: 'Pet fee', amount: 50 },
  ],
  dueDate: addDays(today, -5),
  status: 'sent',
});
addPayment(overdue.id, { amount: 700, method: 'card', reference: 'ch_8812' });

const pending = createInvoice({
  propertyId: 'prop_seaside_2b',
  bookingId: bookings[0].id,
  guestName: 'Maria Gonzalez',
  guestEmail: 'maria@example.com',
  items: [
    { label: 'Stay (5 nights)', amount: 950 },
    { label: 'Cleaning fee', amount: 80 },
  ],
  dueDate: addDays(today, 6),
  status: 'sent',
});

createInvoice({
  propertyId: 'prop_seaside_2b',
  guestName: 'Tom Berger',
  guestEmail: 'tom@example.com',
  items: [{ label: 'Stay (4 nights)', amount: 640 }],
  dueDate: addDays(today, 10),
  status: 'sent',
});

console.log('Seed complete:');
console.log(`  properties : ${collections.properties.all().length}`);
console.log(`  knowledge  : ${collections.knowledge.all().length}`);
console.log(`  bookings   : ${bookings.length}`);
console.log(`  invoices   : ${collections.invoices.all().length} (overdue: ${overdue.id}, pending: ${pending.id})`);
console.log(`  today      : ${today}`);
