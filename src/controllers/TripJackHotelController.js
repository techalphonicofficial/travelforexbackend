const { customerMessage } = require('../utils/customerSafe');
const { friendlyErrors } = require('../utils/friendlyError');

/* Customer-facing error: no supplier names or raw supplier payloads */
const fail = (res, label, error, fallback) => {
    console.error(`Hotel ${label} error:`, error?.message);
    const status = Number(error?.status) >= 400 && Number(error?.status) < 500 ? 400 : 502;
    return res.status(status).json({
        success: false,
        message: customerMessage(error, fallback)
    });
};

class TripJackHotelController {
    constructor(tripJackHotelService, markupService = null) {
        this.tripJackHotelService = tripJackHotelService;
        // customer prices include the admin markup (never the supplier net price)
        this.markupService = markupService;
    }

    /* Stay dates are only in listing / pricing requests: remember them per search */
    rememberStay(body = {}, data = {}) {
        if (!this.markupService) return;
        this.markupService.rememberStay(
            [body.correlationId, data?.correlationId, data?.data?.correlationId],
            body.checkIn || body.checkinDate,
            body.checkOut || body.checkoutDate
        );
    }

    async withMarkup(data, { correlationId, checkIn, checkOut } = {}) {
        if (!this.markupService) return data;
        return this.markupService.applyHotelResponse(data, {
            correlationId: correlationId || data?.correlationId,
            checkIn,
            checkOut
        });
    }

    async listing(req, res) {
        try {
            const data = await this.tripJackHotelService.listing(req.body);
            this.rememberStay(req.body, data);
            await this.withMarkup(data, req.body);
            return res.status(200).json({ success: true, data: friendlyErrors(data, 'Unable to search hotels right now. Please try again.') });
        } catch (error) {
            return fail(res, 'listing', error, 'Unable to search hotels right now. Please try again.');
        }
    }

    async pricing(req, res) {
        try {
            const data = await this.tripJackHotelService.pricing(req.body);
            this.rememberStay(req.body, data);
            await this.withMarkup(data, req.body);
            return res.status(200).json({ success: true, data: friendlyErrors(data, 'Rooms for this hotel are not available right now.') });
        } catch (error) {
            return fail(res, 'pricing', error, 'Rooms for this hotel are not available right now.');
        }
    }

    async review(req, res) {
        try {
            // stay dates are only for the markup, not sent to the supplier
            const { checkIn, checkOut, ...payload } = req.body || {};
            const data = await this.tripJackHotelService.review(payload);
            await this.withMarkup(data, { correlationId: payload.correlationId, checkIn, checkOut });
            return res.status(200).json({ success: true, data: friendlyErrors(data, 'This room is no longer available. Please choose another room.') });
        } catch (error) {
            return fail(res, 'review', error, 'This room is no longer available. Please choose another room.');
        }
    }

    async getNationalities(req, res) {
        try {
            const data = await this.tripJackHotelService.getNationalities();
            return res.status(200).json({ success: true, data });
        } catch (error) {
            return fail(res, 'nationalities', error, 'Unable to load nationalities.');
        }
    }

    /*
     * Not routed: hotel booking happens only on the server after a
     * verified payment (IciciPaymentService.handleHotelBookingAfterPayment).
     */
    async bookHotel(req, res) {
        return res.status(404).json({ success: false, message: 'Not found' });
    }
}

module.exports = TripJackHotelController;
