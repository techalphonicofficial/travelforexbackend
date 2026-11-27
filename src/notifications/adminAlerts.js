/**
 * Admin bell alerts for TripJack bookings (table notifications, types
 * "tripjack_*", reference_id = booking id), created from booking changes.
 * Only users with the "TripJack Bookings" permission see them.
 */

const { Op } = require('sequelize');

const TYPE_PREFIX = 'tripjack_';
const PERMISSION = 'TripJack Bookings';

const money = (n) => `Rs. ${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const label = (row) => {
    const data = row.booking_data || {};
    if (String(row.booking_type).toUpperCase() === 'HOTEL') {
        return data.hotel?.hotelName || data.hotel?.name || data.tripjack?.review?.hotelName || 'Hotel';
    }
    const trips = data.review?.tripInfos || data.tripJack?.bookingDetails?.itemInfos?.AIR?.tripInfos || [];
    const list = (Array.isArray(trips) ? trips : []).map((t) => {
        const s = Array.isArray(t?.sI) ? t.sI : [];
        return s.length ? `${s[0].da?.code}-${s[s.length - 1].aa?.code}` : null;
    }).filter(Boolean);
    return list.join(', ') || 'Flight';
};

const ALERTS = {
    PAYMENT_SUCCESS: (b) => ['Payment received', `${money(b.amount)} received. Booking is being confirmed.`],
    PAYMENT_FAILED: (b) => ['Payment failed', `Payment of ${money(b.amount)} did not go through.`],
    BOOKING_CONFIRMED: () => ['Booking confirmed', 'Confirmed by TripJack.'],
    BOOKING_FAILED: (b) => ['Booking failed - refund needed', `Paid ${money(b.amount)} but not confirmed. Please refund.`],
    BOOKING_CANCELLED: () => ['Booking cancelled', 'Booking is now cancelled. Check whether a refund is due.'],
    ON_HOLD: () => ['Hotel on hold', 'TripJack has kept this hotel on hold.'],
    PNR_GENERATED: (b) => ['PNR received', `PNR ${b.booking_data?.pnr || b.provider_reference || ''}`],
    TICKET_ISSUED: () => ['E-ticket issued', 'E-ticket numbers received for all travellers.'],
    HOTEL_CONFIRMATION: (b) => ['Hotel confirmation number', `Confirmation no. ${b.booking_data?.tripjack?.hotelConfirmationNumber || ''}`],
    NEEDS_REVIEW: () => ['Booking needs review', 'TripJack status is unclear. Please check it.'],
    CUSTOMER_REQUEST: (b) => ['Customer request to pass on', `"${String(b.booking_data?.notes || b.booking_data?.specialRequest || '').slice(0, 140)}" (not sent by TripJack API; add it in the supplier panel)`]
};

/* Alerts for one booking update (previous() = value before the update) */
const detectAdminEvents = (booking) => {
    const events = [];
    const now = booking.get('booking_data') || {};
    const before = booking.previous('booking_data') || {};
    const status = booking.get('status');
    const prev = booking.previous('status');

    if (status !== prev && status === 'CANCELLED') events.push('BOOKING_CANCELLED');
    if (status !== prev && status === 'ON_HOLD') events.push('ON_HOLD');
    if (now.ticketSync?.hasTickets && !before.ticketSync?.hasTickets) events.push('TICKET_ISSUED');
    if (now.tripjack?.hotelConfirmationNumber && !before.tripjack?.hotelConfirmationNumber) events.push('HOTEL_CONFIRMATION');
    if (now.needsManualReview && !before.needsManualReview) events.push('NEEDS_REVIEW');
    return events;
};

const alertFor = async (event, booking) => {
    const build = ALERTS[event];
    const row = booking?.get ? booking.get({ plain: true }) : booking;
    if (!build || !row?.id) return null;

    const Notification = require('../models/Notification');
    const [title, text] = build(row);
    // one alert per booking + event
    const [alert] = await Notification.findOrCreate({
        where: { type: `${TYPE_PREFIX}${event.toLowerCase()}`, reference_id: String(row.id) },
        defaults: {
            title: title.slice(0, 250),
            message: `${row.booking_reference} (${label(row)}): ${text}`,
            type: `${TYPE_PREFIX}${event.toLowerCase()}`,
            reference_id: String(row.id),
            is_read: false
        }
    });
    return alert;
};

/* ---------------- bell ---------------- */

const canSeeBookings = (user) => require('../utils/rbacConfig').hasPermission(user, PERMISSION);

const visibleTo = (user) => (canSeeBookings(user)
    ? {}
    : { [Op.or]: [{ type: null }, { type: { [Op.notLike]: `${TYPE_PREFIX}%` } }] });

/* Page an alert opens (null = none) */
const linkFor = (row) => {
    const type = String(row.type || '');
    if (type.startsWith(TYPE_PREFIX) && row.reference_id) {
        return `/admin/providers/tripjack-bookings?booking=${encodeURIComponent(row.reference_id)}`;
    }
    if (type === 'new_lead' || type === 'new_enquiry') return '/crm/leads';
    if (type === 'new_booking') return /hotel/i.test(row.title) ? '/admin/bookings/hotel-bookings' : '/admin/bookings/package-bookings';
    return null;
};

const listFor = async (user, limit = 15) => {
    const Notification = require('../models/Notification');
    const where = visibleTo(user);
    const [unread, rows] = await Promise.all([
        Notification.count({ where: { ...where, is_read: false } }),
        Notification.findAll({ where, order: [['is_read', 'ASC'], ['created_at', 'DESC']], limit, raw: true })
    ]);
    return {
        unread,
        items: rows.map((row) => ({
            id: row.id,
            title: row.title,
            message: row.message,
            type: row.type,
            read: row.is_read,
            at: row.created_at,
            link: linkFor(row)
        }))
    };
};

const markRead = async (user, id = null) => {
    const Notification = require('../models/Notification');
    const where = { ...visibleTo(user), is_read: false };
    if (id) where.id = id;
    const [count] = await Notification.update({ is_read: true }, { where });
    return count;
};

module.exports = { ALERTS, detectAdminEvents, alertFor, listFor, markRead, linkFor, visibleTo };
