/**
 * Customer texts of the flight / hotel booking pages (price disclaimer,
 * booking instructions, terms), edited by admins. One list item per line.
 * Stored in app_settings (key booking_content); blank = the default below.
 */

const KEY = 'booking_content';
const FIELDS = ['disclaimerTitle', 'disclaimer', 'instructions', 'terms'];
const LIST_FIELDS = ['instructions', 'terms'];
const MAX = { disclaimerTitle: 120, disclaimer: 1500, instructions: 8000, terms: 12000 };

/*
 * "Hold" on the Review & Pay page: no hold is made, the customer is asked
 * to contact customer care (call / SMS / WhatsApp). Same for flights and hotels.
 */
const HOLD_DEFAULTS = {
    message: 'To hold this booking, please contact our customer care team by call, message or WhatsApp. Holds are subject to airline/hotel guidelines and availability for the selected fare or room.',
    numbers: ['+91 93126 97020', '+91 93113 97020', '+91 93100 97020']
};
const MAX_HOLD_NUMBERS = 6;

/* Phone numbers with a country code: "+91 93126 97020" (10-15 digits) */
const holdNumbers = (value) => toList(value, 600)
    .map((line) => line.replace(/[^\d+]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((line) => {
        const digits = line.replace(/\D/g, '');
        return digits.length >= 10 && digits.length <= 15;
    })
    .slice(0, MAX_HOLD_NUMBERS);

const DEFAULTS = {
    flight: {
        disclaimerTitle: 'Please note before you continue',
        disclaimer: 'Fares and seats shown for the selected dates are subject to change until your booking is confirmed. We will check the latest price with the airline in the next step.',
        instructions: [
            'Search your route, travel dates, travellers and cabin class.',
            'Compare fares, baggage and refund rules, then select a flight for every sector.',
            'Check the flight and fare details. The latest price is confirmed with the airline.',
            'Enter traveller names exactly as on the government photo ID or passport.',
            'Choose seats, meals and extra baggage if you need them.',
            'Check every detail on the Review & Pay page. Details cannot be changed after payment.',
            'Pay securely. Your PNR and e-ticket appear in My Bookings and are sent by email.'
        ],
        terms: [
            'Fares are guaranteed only after the ticket is issued.',
            'Traveller names must match the government ID or passport. Names cannot be changed after ticketing.',
            'Travellers are responsible for valid passports, visas and other travel documents.',
            'Cancellation, date change and no-show charges follow the airline fare rules.',
            'Booking charges and GST on them, if any, are non-refundable if you cancel.',
            'Flight timings, terminals and schedules can be changed by the airline.',
            'Seats, meals and extra baggage depend on airline confirmation.',
            'Frequent flyer credit and special requests depend on the airline and are not guaranteed.',
            'Refunds go to the original payment method after the airline processes them.'
        ]
    },
    hotel: {
        disclaimerTitle: 'Please note before you continue',
        disclaimer: 'Room prices and availability shown for the selected dates are subject to change until your booking is confirmed. We will check the latest price with the hotel before payment.',
        instructions: [
            'Search your city or hotel with dates, rooms and guests.',
            'Open a hotel to see photos, property details, rooms and policies.',
            'Select a room. The latest price is confirmed with the hotel.',
            'Enter guest names exactly as on the government photo ID.',
            'Add GST details and any special request.',
            'Check every detail on the Review & Pay page. Details cannot be changed after payment.',
            'Pay securely. Your voucher appears in My Bookings.'
        ],
        terms: [
            'The booking is confirmed only after successful payment and hotel confirmation.',
            'All guests must carry a valid government photo ID. Foreign nationals need a passport and valid visa.',
            'The hotel may refuse check-in if its own check-in rules are not met.',
            'Cancellation and no-show charges follow the policy of the selected room.',
            'Booking charges and GST on them, if any, are non-refundable if you cancel.',
            'Fees collected by the hotel are not part of the price unless stated and are paid at the hotel.',
            'Early check-in, late check-out, bed type and special requests depend on the hotel and are not guaranteed.',
            'Guest names cannot be changed after the booking is confirmed.',
            'Refunds go to the original payment method after the hotel processes them.'
        ]
    }
};

const clean = (value, max) => String(value ?? '').replace(/\r\n/g, '\n').replace(/[<>]/g, '').trim().slice(0, max);
const toList = (value, max) => clean(Array.isArray(value) ? value.join('\n') : value, max)
    .split('\n').map((line) => line.trim()).filter(Boolean);

class BookingContentService {
    constructor(appSettingRepo) {
        this.repo = appSettingRepo;
    }

    static normalize(raw) {
        const out = {};
        Object.entries(DEFAULTS).forEach(([type, defaults]) => {
            out[type] = {};
            FIELDS.forEach((field) => {
                const isList = LIST_FIELDS.includes(field);
                const value = isList ? toList(raw?.[type]?.[field], MAX[field]) : clean(raw?.[type]?.[field], MAX[field]);
                out[type][field] = value.length ? value : defaults[field];
            });
        });
        const message = clean(raw?.hold?.message, 1000);
        const numbers = holdNumbers(raw?.hold?.numbers);
        out.hold = {
            message: message || HOLD_DEFAULTS.message,
            numbers: numbers.length ? numbers : HOLD_DEFAULTS.numbers
        };
        return out;
    }

    async get() {
        try {
            const stored = await this.repo.get(KEY);
            return BookingContentService.normalize(stored ? JSON.parse(stored) : {});
        } catch (error) {
            console.error('Booking content could not be loaded:', error.message);
            return BookingContentService.normalize({});
        }
    }

    async save(body = {}) {
        const raw = {};
        Object.keys(DEFAULTS).forEach((type) => {
            raw[type] = {};
            FIELDS.forEach((field) => { raw[type][field] = body[`${type}_${field}`]; });
        });
        raw.hold = { message: body.hold_message, numbers: body.hold_numbers };
        const content = BookingContentService.normalize(raw);
        await this.repo.set(KEY, JSON.stringify(content));
        return content;
    }
}

BookingContentService.FIELDS = FIELDS;
module.exports = BookingContentService;
