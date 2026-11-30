const DAILY_BOOKING_LIMIT = 2;
const INACTIVE_STATUSES = ['Cancelled', 'Archived'];

function scheduledBookings(bookings) {
  return bookings.filter((booking) => !INACTIVE_STATUSES.includes(booking.status));
}

function datesExceedingCapacity(existing, incoming) {
  const before = new Map(scheduledBookings(existing).map(({ id, eventDate }) => [id, eventDate]));
  const counts = new Map();
  const addedDates = new Set();
  for (const { id, eventDate } of scheduledBookings(incoming)) {
    counts.set(eventDate, (counts.get(eventDate) || 0) + 1);
    if (before.get(id) !== eventDate) addedDates.add(eventDate);
  }
  // Existing overbooked dates can be corrected in stages, but cannot receive another booking.
  return [...addedDates].filter((date) => counts.get(date) > DAILY_BOOKING_LIMIT).sort();
}

function newlyConfirmed(existing, incoming) {
  const before = new Map(existing.map((booking) => [booking.id, booking.status]));
  return incoming.filter((booking) => booking.status === 'Confirmed' && before.get(booking.id) !== 'Confirmed')
    .map((booking) => booking.id);
}

module.exports = { DAILY_BOOKING_LIMIT, datesExceedingCapacity, newlyConfirmed };
