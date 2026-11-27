/**
 * Booking notifications from booking row changes.
 *
 * Every flight / hotel status change in the code goes through an instance
 * update / save, so one Sequelize hook covers payment callbacks, status
 * polling, ticket sync and admin actions alike. Sequelize runs afterUpdate
 * before it resets previous values, so previous() is the old value here.
 *
 *   payment_status -> SUCCESS            PAYMENT_SUCCESS
 *   payment_status -> FAILED             PAYMENT_FAILED
 *   status -> BOOKED                     BOOKING_CONFIRMED (includes PNR if known)
 *   PNR first known on a booked flight   PNR_GENERATED
 *   status -> BOOKING_FAILED after pay   BOOKING_FAILED
 *
 * BOOKING_CREATED is sent from BookingService when the payment starts.
 */

const SUPPLIER_ID = /^TJ[A-Z]?\d{6,}$/i;

const pnrOf = (bookingData, providerReference, providerBookingId) => {
    const data = bookingData || {};
    if (data.pnr && !SUPPLIER_ID.test(String(data.pnr))) return String(data.pnr);
    const ref = String(providerReference || '').trim();
    if (!ref || SUPPLIER_ID.test(ref) || ref === String(providerBookingId || '')) return '';
    return ref;
};

const detectEvents = (booking) => {
    const events = [];
    const status = booking.get('status');
    const prevStatus = booking.previous('status');
    const payment = booking.get('payment_status');
    const prevPayment = booking.previous('payment_status');

    if (payment !== prevPayment) {
        if (payment === 'SUCCESS' && !['REFUNDED', 'PARTIALLY_REFUNDED'].includes(prevPayment)) events.push('PAYMENT_SUCCESS');
        if (payment === 'FAILED') events.push('PAYMENT_FAILED');
    }

    const isFlight = String(booking.get('booking_type')).toUpperCase() === 'FLIGHT';
    const pnr = isFlight ? pnrOf(booking.get('booking_data'), booking.get('provider_reference'), booking.get('provider_booking_id')) : '';
    const prevPnr = isFlight ? pnrOf(booking.previous('booking_data'), booking.previous('provider_reference'), booking.previous('provider_booking_id')) : '';

    if (status !== prevStatus) {
        if (status === 'BOOKED') events.push('BOOKING_CONFIRMED');
        if (status === 'BOOKING_FAILED' && payment === 'SUCCESS' && prevStatus !== 'REFUNDED') events.push('BOOKING_FAILED');
    }

    // PNR arriving after confirmation (the confirmation email already
    // carries a PNR that is known at that moment)
    if (isFlight && pnr && !prevPnr && status === 'BOOKED' && prevStatus === 'BOOKED') {
        events.push('PNR_GENERATED');
    }

    return events;
};

const { detectAdminEvents, alertFor } = require('./adminAlerts');

let service = null;

/* Customer email (when the event has one) + admin bell alert */
const announce = (event, booking, { customer = true } = {}) => {
    const row = booking?.get ? booking.get({ plain: true }) : booking;
    if (customer && service) service.notifyBooking(event, row);
    setImmediate(() => {
        alertFor(event, row).catch((error) => console.error(`Admin alert ${event} failed:`, error.message));
        // paid booking with a note / special request: ops must pass it on by hand
        const data = row?.booking_data || {};
        if (event === 'PAYMENT_SUCCESS' && String(data.notes || data.specialRequest || '').trim()) {
            alertFor('CUSTOMER_REQUEST', row).catch((error) => console.error('Admin alert CUSTOMER_REQUEST failed:', error.message));
        }
    });
};

const registerBookingNotifications = (Booking, notificationService) => {
    service = notificationService;
    Booking.addHook('afterUpdate', 'customerNotifications', (booking) => {
        try {
            detectEvents(booking).forEach((event) => announce(event, booking));
            detectAdminEvents(booking).forEach((event) => announce(event, booking, { customer: false }));
        } catch (error) {
            // never break the booking update
            console.error('Booking notification hook error:', error.message);
        }
    });
};

module.exports = { registerBookingNotifications, detectEvents, announce };
