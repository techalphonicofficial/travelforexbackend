/**
 * Price markup on supplier (TripJack) flight and hotel fares.
 *
 * - Settings live on the active TRIPJACK row of provider_configs
 *   (markup_settings JSONB) and are edited on the admin API settings page.
 * - Customers only ever see marked-up prices: the markup is folded into
 *   "Taxes & fees" (flight fC.TAF / hotel pricing.taxes). Customers get no
 *   tax / fee breakup (flight afC, hotel mf / mft) and no supplier net
 *   fields (NF, NCM, commercial), so the markup cannot be picked out.
 * - TripJack is always paid the real (net) amount; only the payment
 *   gateway charges net + markup.
 *
 * Flight rules (client requirement):
 *   Domestic       one unit = each one-way sector (return = 2 units)
 *   International  one unit = the whole return trip (one-way = 1 unit)
 *   Connecting flights are one sector.
 *   PERCENTAGE  adult / child: % of the fare; FIXED: amount x pax x units
 *   Infant      flat amount x units in both modes (default 100 dom / 300 intl)
 *   Add-ons (seat / meal / baggage) carry no markup.
 * GST (admin rate, default 18%) is added on top of every markup, infant
 * charges included. It is part of the amount added to the customer price.
 * Hotel rules:
 *   PERCENTAGE  % of the room total; FIXED: amount x rooms x nights
 */

const NodeCache = require('node-cache');

const TYPES = ['PERCENTAGE', 'FIXED'];
const PAX_TYPES = ['ADULT', 'CHILD', 'INFANT'];
const SETTINGS_TTL_MS = 30 * 1000;
const LIMITS = { PERCENTAGE: 100, FIXED: 100000, INFANT: 10000 };

const DEFAULT_SETTINGS = Object.freeze({
    flight: {
        domestic: { type: 'FIXED', value: 0, infant: 100 },
        international: { type: 'FIXED', value: 0, infant: 300 }
    },
    hotel: { type: 'PERCENTAGE', value: 0 },
    gstRate: 18
});

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const toNumber = (value, max) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return round2(Math.min(n, max));
};

const toType = (value, fallback) => {
    const type = String(value || '').toUpperCase();
    return TYPES.includes(type) ? type : fallback;
};

const rule = (raw = {}, fallback) => {
    const type = toType(raw.type, fallback.type);
    return {
        type,
        value: toNumber(raw.value ?? fallback.value, LIMITS[type])
    };
};

/* Clean, bounded settings from any stored / posted value */
const normalizeSettings = (raw = {}) => {
    const src = raw && typeof raw === 'object' ? raw : {};
    const flight = src.flight || {};
    const d = DEFAULT_SETTINGS;
    return {
        flight: {
            domestic: {
                ...rule(flight.domestic, d.flight.domestic),
                infant: toNumber(flight.domestic?.infant ?? d.flight.domestic.infant, LIMITS.INFANT)
            },
            international: {
                ...rule(flight.international, d.flight.international),
                infant: toNumber(flight.international?.infant ?? d.flight.international.infant, LIMITS.INFANT)
            }
        },
        hotel: rule(src.hotel, d.hotel),
        gstRate: toNumber(src.gstRate ?? d.gstRate, 100),
        ...(src.updatedAt && { updatedAt: src.updatedAt }),
        ...(src.updatedBy && { updatedBy: src.updatedBy })
    };
};

/*
 * Customer price for one net amount: the marked-up price is rounded up to
 * a whole rupee so it does not look computed. No markup -> no rounding.
 */
const markupOn = (net, rawMarkup, gstRate = 0) => {
    const base = Number(net) || 0;
    const raw = (Number(rawMarkup) || 0) * (1 + (Number(gstRate) || 0) / 100);
    if (raw <= 0) return 0;
    return round2(Math.ceil(round2(base + raw)) - base);
};

/*
 * Everything added to the net price (round-up included) is GST inclusive:
 * profit = added / (1 + rate), GST = the rest.
 */
const splitGst = (added, gstRate) => {
    const total = Number(added) || 0;
    const rate = Number(gstRate) || 0;
    const profitAmount = round2(total / (1 + rate / 100));
    return { gstRate: rate, profitAmount, gstAmount: round2(total - profitAmount) };
};

/* ---------------- flight helpers ---------------- */

const airportCountry = (airport) =>
    String(airport?.countryCode || airport?.country || '').trim().toUpperCase();

/* true / false when segments tell, null when they do not */
const segmentsDomestic = (segments) => {
    const countries = (Array.isArray(segments) ? segments : [])
        .flatMap((s) => [airportCountry(s?.da), airportCountry(s?.aa)])
        .filter(Boolean);
    if (!countries.length) return null;
    return countries.every((c) => c === 'IN' || c === 'INDIA');
};

const placeCode = (place) =>
    String(place?.code || place?.cityCode || place || '').trim().toUpperCase();

/* International return: A -> B and B -> A */
const isReturnRoute = (routeInfos) => {
    if (!Array.isArray(routeInfos) || routeInfos.length !== 2) return false;
    const [out, back] = routeInfos;
    return (
        placeCode(out?.fromCityOrAirport) === placeCode(back?.toCityOrAirport) &&
        placeCode(out?.toCityOrAirport) === placeCode(back?.fromCityOrAirport)
    );
};

/*
 * Journeys (origin -> destination, connections included) that a set of
 * segments covers: segments arriving at a searched destination close a
 * journey. Falls back to the return flag (isRs) when routes are unknown.
 */
const journeysIn = (segments, routeInfos) => {
    const list = Array.isArray(segments) ? segments : [];
    if (!list.length) return 0;

    const destinations = (Array.isArray(routeInfos) ? routeInfos : [])
        .map((r) => placeCode(r?.toCityOrAirport))
        .filter(Boolean);

    if (destinations.length) {
        const count = list.filter((s) => {
            const codes = [s?.aa?.code, s?.aa?.cityCode].map((c) => String(c || '').toUpperCase());
            return destinations.some((d) => codes.includes(d));
        }).length;
        if (count > 0) return count;
    }

    let journeys = 1;
    for (let i = 1; i < list.length; i += 1) {
        if (Boolean(list[i]?.isRs) !== Boolean(list[i - 1]?.isRs)) journeys += 1;
    }
    return journeys;
};

/* Markup units for one journey: international return counts once for both ways */
const unitsPerJourney = (domestic, routeInfos) =>
    !domestic && isReturnRoute(routeInfos) ? 0.5 : 1;

const fareTotal = (fare) => Number(fare?.fC?.TF ?? fare?.fC?.NF ?? 0) || 0;

/*
 * Customer copy keeps only totals: no net fare / commission (NF, NCM) and
 * no line-by-line tax breakup (afC), so the markup cannot be picked out.
 */
const stripNet = (target) => {
    if (!target || typeof target !== 'object') return;
    if (target.fC) {
        delete target.fC.NF;
        delete target.fC.NCM;
    }
    delete target.afC;
};

/* Add markup to one fare: total (TF) and "Taxes & fees" (TAF) */
const addToFare = (fare, amount) => {
    if (!fare || !amount) return;
    fare.fC = fare.fC || {};
    fare.fC.TF = round2(Number(fare.fC.TF || 0) + amount);
    fare.fC.TAF = round2(Number(fare.fC.TAF || 0) + amount);
};

/* ---------------- hotel helpers ---------------- */

const nightsBetween = (checkIn, checkOut) => {
    const a = Date.parse(String(checkIn || '').slice(0, 10));
    const b = Date.parse(String(checkOut || '').slice(0, 10));
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    const nights = Math.round((b - a) / 86400000);
    return nights >= 1 && nights <= 90 ? nights : null;
};

const isHotelOption = (value) =>
    value && typeof value === 'object' && !Array.isArray(value) &&
    value.pricing && typeof value.pricing === 'object' &&
    Number.isFinite(Number(value.pricing.totalPrice)) &&
    (Array.isArray(value.roomInfo) || value.optionId);

class MarkupService {
    constructor(sequelize) {
        this.sequelize = sequelize;
        this.cache = null; // { at, settings, providerId }
        this.schemaReady = null;
        // hotel stay length by correlationId (review responses carry no dates)
        this.stays = new NodeCache({ stdTTL: 12 * 60 * 60, checkperiod: 600, maxKeys: 50000 });
    }

    static defaults() {
        return normalizeSettings(DEFAULT_SETTINGS);
    }

    static normalize(raw) {
        return normalizeSettings(raw);
    }

    /* markup_settings column (also added by a migration) */
    ensureSchema() {
        if (!this.schemaReady) {
            this.schemaReady = this.sequelize
                .query('ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS markup_settings JSONB')
                .catch((error) => {
                    this.schemaReady = null;
                    throw error;
                });
        }
        return this.schemaReady;
    }

    /* Active TripJack row: same choice as TripJackConfigService.getConfig */
    async loadActive() {
        await this.ensureSchema();
        const [rows] = await this.sequelize.query(
            `SELECT id, markup_settings FROM provider_configs
             WHERE provider_name = 'TRIPJACK'
             ORDER BY updated_at DESC LIMIT 1`
        );
        const row = rows?.[0] || null;
        return {
            providerId: row?.id ?? null,
            settings: normalizeSettings(row?.markup_settings || DEFAULT_SETTINGS)
        };
    }

    async getSettings({ fresh = false } = {}) {
        if (!fresh && this.cache && Date.now() - this.cache.at < SETTINGS_TTL_MS) {
            return this.cache.settings;
        }
        try {
            const active = await this.loadActive();
            this.cache = { at: Date.now(), ...active };
            return active.settings;
        } catch (error) {
            console.error('Markup settings could not be loaded:', error.message);
            // keep using the last known settings; none yet -> no markup
            return this.cache?.settings || MarkupService.defaults();
        }
    }

    async getActive() {
        const active = await this.loadActive();
        this.cache = { at: Date.now(), ...active };
        return active;
    }

    /* Admin save. updated_at is left alone so the active row does not change. */
    async saveSettings(providerId, raw, updatedBy = null) {
        await this.ensureSchema();
        const settings = {
            ...normalizeSettings(raw),
            updatedAt: new Date().toISOString(),
            ...(updatedBy && { updatedBy })
        };
        await this.sequelize.query(
            'UPDATE provider_configs SET markup_settings = CAST(:settings AS JSONB) WHERE id = :id',
            { replacements: { settings: JSON.stringify(settings), id: providerId } }
        );
        this.cache = null;
        return settings;
    }

    /* =========================================================
       FLIGHTS
    ========================================================= */

    static flightRule(settings, domestic) {
        return domestic ? settings.flight.domestic : settings.flight.international;
    }

    /* Markup per traveller type for one priced fare covering `units` */
    static fareMarkup(fd, flightRule, units, gstRate = 0) {
        const out = {};
        PAX_TYPES.forEach((type) => {
            const fare = fd?.[type];
            if (!fare) return;
            const net = fareTotal(fare);
            let raw = 0;
            if (type === 'INFANT') {
                raw = flightRule.infant * units;
            } else if (flightRule.type === 'PERCENTAGE') {
                raw = (net * flightRule.value) / 100;
            } else {
                raw = flightRule.value * units;
            }
            out[type] = markupOn(net, raw, gstRate);
        });
        return out;
    }

    /*
     * Applies markup to every priced fare in a list of trips (search lists,
     * review tripInfos). A trip without a price adds its journeys to the
     * previous priced trip. Returns per-type markup summed over the trips.
     */
    static applyToTrips(trips, settings, { routeInfos, domesticHint }) {
        const list = Array.isArray(trips) ? trips : [];
        const perType = { ADULT: 0, CHILD: 0, INFANT: 0 };
        let domesticSeen = null;

        const priced = [];
        list.forEach((trip) => {
            const fares = Array.isArray(trip?.totalPriceList) ? trip.totalPriceList : [];
            const journeys = journeysIn(trip?.sI, routeInfos) || 1;
            if (fares.length || !priced.length) {
                priced.push({ trip, fares, journeys });
            } else {
                priced[priced.length - 1].journeys += journeys;
            }
        });

        priced.forEach(({ trip, fares, journeys }) => {
            const fromSegments = segmentsDomestic(trip?.sI);
            const domestic = fromSegments ?? (domesticHint !== false);
            domesticSeen = domesticSeen === null ? domestic : domesticSeen && domestic;
            const flightRule = MarkupService.flightRule(settings, domestic);
            const units = journeys * unitsPerJourney(domestic, routeInfos);

            fares.forEach((fareItem, index) => {
                const markup = MarkupService.fareMarkup(fareItem?.fd, flightRule, units, settings.gstRate);
                PAX_TYPES.forEach((type) => {
                    const fare = fareItem?.fd?.[type];
                    if (!fare) return;
                    addToFare(fare, markup[type] || 0);
                    stripNet(fare);
                    // one fare per trip is what gets booked (review / fare-validate)
                    if (index === 0) perType[type] = round2(perType[type] + (markup[type] || 0));
                });
            });
        });

        return { perType, domestic: domesticSeen !== false };
    }

    /* Search response: every list of trips, prices only per traveller */
    async applyFlightSearch(response, request = {}) {
        const settings = await this.getSettings();
        const tripInfos =
            response?.searchResult?.tripInfos ||
            response?.data?.searchResult?.tripInfos ||
            null;
        if (!tripInfos || typeof tripInfos !== 'object') return response;

        const routeInfos = request?.searchQuery?.routeInfos || request?.routeInfos || [];
        Object.values(tripInfos).forEach((trips) => {
            (Array.isArray(trips) ? trips : []).forEach((trip) => {
                MarkupService.applyToTrips([trip], settings, { routeInfos });
            });
        });
        return response;
    }

    /*
     * Review / fare-validate body: per-traveller fares and the itinerary
     * total. Returns the markup for the whole booking (all travellers).
     */
    static applyFlightItinerary(body, settings, paxCounts = null) {
        if (!body || typeof body !== 'object') return { amount: 0 };
        const searchQuery = body.searchQuery || {};
        const routeInfos = searchQuery.routeInfos || [];
        const pax = paxCounts || searchQuery.paxInfo || {};

        const { perType, domestic } = MarkupService.applyToTrips(body.tripInfos, settings, {
            routeInfos,
            domesticHint: searchQuery.isDomestic
        });

        const amount = round2(PAX_TYPES.reduce(
            (sum, type) => sum + (perType[type] || 0) * (Number(pax[type]) || 0),
            0
        ));

        const total = body.totalPriceInfo?.totalFareDetail;
        if (total) {
            addToFare(total, amount);
            stripNet(total);
        }

        const flightRule = MarkupService.flightRule(settings, domestic);
        return {
            amount,
            perTraveller: perType,
            pax: PAX_TYPES.reduce((acc, type) => ({ ...acc, [type]: Number(pax[type]) || 0 }), {}),
            domestic,
            rule: { ...flightRule },
            ...splitGst(amount, settings.gstRate)
        };
    }

    async applyFlightReview(response) {
        const settings = await this.getSettings();
        const body = response?.data && response.data.tripInfos ? response.data : response;
        if (!body?.tripInfos) return response;
        MarkupService.applyFlightItinerary(body, settings);
        return response;
    }

    /*
     * Markup for a booking, from the raw fare-validate body (left untouched).
     * Travellers are counted from the booking's own passenger list.
     */
    async flightBookingMarkup(fareValidateBody, passengers = []) {
        const settings = await this.getSettings();
        const pax = { ADULT: 0, CHILD: 0, INFANT: 0 };
        (Array.isArray(passengers) ? passengers : []).forEach((p) => {
            const type = String(p?.type || '').toUpperCase();
            if (pax[type] !== undefined) pax[type] += 1;
        });
        const copy = JSON.parse(JSON.stringify(fareValidateBody || {}));
        return MarkupService.applyFlightItinerary(copy, settings, pax);
    }

    /* =========================================================
       HOTELS
    ========================================================= */

    /* Remember stay length for a search (pricing / review carry no dates) */
    rememberStay(correlationIds, checkIn, checkOut) {
        const nights = nightsBetween(checkIn, checkOut);
        if (!nights) return null;
        (Array.isArray(correlationIds) ? correlationIds : [correlationIds])
            .filter(Boolean)
            .forEach((id) => this.stays.set(String(id), nights));
        return nights;
    }

    stayNights(correlationId, fallback = {}) {
        const known = correlationId ? this.stays.get(String(correlationId)) : undefined;
        return known || nightsBetween(fallback.checkIn, fallback.checkOut) || 1;
    }

    static hotelMarkup(option, hotelRule, nights, gstRate = 0) {
        const net = Number(option?.pricing?.totalPrice) || 0;
        const rooms = Math.max(1, Array.isArray(option?.roomInfo) ? option.roomInfo.length : 1);
        const raw = hotelRule.type === 'PERCENTAGE'
            ? (net * hotelRule.value) / 100
            : hotelRule.value * rooms * nights;
        const amount = markupOn(net, raw, gstRate);
        return { amount, net, rooms, nights, ...splitGst(amount, gstRate) };
    }

    /*
     * Customer copy of a hotel option for a known markup amount. Taxes and
     * supplier fees (mf, mft) become one "taxes" figure that also holds the
     * markup, so no separate fee can be picked out.
     */
    static applyHotelOption(option, amount) {
        if (!option || typeof option !== 'object') return option;
        const pricing = option.pricing || {};
        const net = Number(pricing.totalPrice) || 0;
        const markup = Number(amount) || 0;
        delete option.commercial;

        const total = round2(net + markup);
        option.pricing = {
            ...pricing,
            totalPrice: total,
            taxes: round2(Number(pricing.taxes || 0) + Number(pricing.mf || 0) + Number(pricing.mft || 0) + markup),
            mf: 0,
            mft: 0
        };
        if (!markup) return option;

        // a cancelled stay costs the supplier charge plus the markup (not refunded)
        const penalties = option.cancellation?.penalties;
        if (Array.isArray(penalties) && net > 0) {
            option.cancellation = {
                ...option.cancellation,
                penalties: penalties.map((p) => {
                    const value = Number(p?.amount);
                    if (!Number.isFinite(value) || value <= 0) return p;
                    return { ...p, amount: Math.min(total, round2(value + markup)) };
                })
            };
        }
        return option;
    }

    /* Listing / pricing / review response: every room option, in place */
    async applyHotelResponse(response, { correlationId, checkIn, checkOut } = {}) {
        const settings = await this.getSettings();
        const nights = this.stayNights(correlationId, { checkIn, checkOut });
        const seen = new WeakSet();

        const walk = (value, depth = 0) => {
            if (!value || typeof value !== 'object' || depth > 8 || seen.has(value)) return;
            seen.add(value);
            if (Array.isArray(value)) {
                value.forEach((item) => walk(item, depth + 1));
                return;
            }
            if (isHotelOption(value)) {
                const { amount } = MarkupService.hotelMarkup(value, settings.hotel, nights, settings.gstRate);
                MarkupService.applyHotelOption(value, amount);
                return;
            }
            Object.entries(value).forEach(([key, child]) => {
                // hotel content (descriptions, images) has no prices
                if (['hotelContent', 'images', 'image'].includes(key)) return;
                walk(child, depth + 1);
            });
        };

        walk(response);
        return response;
    }

    /* Markup for a hotel booking from the raw server review option */
    async hotelBookingMarkup(option, { correlationId, checkIn, checkOut } = {}) {
        const settings = await this.getSettings();
        const nights = this.stayNights(correlationId, { checkIn, checkOut });
        const result = MarkupService.hotelMarkup(option, settings.hotel, nights, settings.gstRate);
        return { ...result, rule: { ...settings.hotel } };
    }
}

MarkupService.round2 = round2;
MarkupService.stripNet = stripNet;

module.exports = MarkupService;
