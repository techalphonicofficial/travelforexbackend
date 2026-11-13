/**
 * TripJack Air (flight) API certification run — UAT only.
 *
 *   node seeds/tripjack_flight_certification.js          # all test cases (1-15)
 *   node seeds/tripjack_flight_certification.js 2,4      # only these cases (15 = cleanup)
 *
 * Same format as the hotel certification: every request / response is saved as
 * "Test Case N/TJ test Flight ... Request.json", a README sums up the run and the
 * folder is zipped in Downloads. It creates real bookings on the TEST account,
 * so it refuses to run when the configured flight URL is not the apitest (UAT) one.
 *
 * Optional env: CERT_EMAIL, CERT_PHONE, CERT_PAN, CERT_GST, CERT_GST_NAME,
 *               CERT_PASSPORT, CERT_LAST_NAME, CERT_START_DAYS
 */
require('dotenv').config();

const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const container = require('../src/container');

const { tripJackClient: client, tripJackConfigService } = container.services;

/* ---------------- test identities (UAT only) ---------------- */

const EMAIL = process.env.CERT_EMAIL || 'info@travel-forex.com';
const PHONE = process.env.CERT_PHONE || '9999457020';
const PAN = process.env.CERT_PAN || 'AAAPV1234K';
const GST = { gstNumber: process.env.CERT_GST || '07AAACT1234K1Z5', registeredName: process.env.CERT_GST_NAME || 'Travel Forex' };
const PASSPORT_BASE = process.env.CERT_PASSPORT || 'T8237561';
const LAST_NAME = process.env.CERT_LAST_NAME || 'Verma';
const ADULT_NAMES = ['Rohan', 'Aditya', 'Karan', 'Vikram', 'Sanjay', 'Rahul', 'Amit', 'Nikhil'];
const CHILD_NAMES = ['Aarav', 'Vihaan', 'Ishaan', 'Kabir'];
const INFANT_NAMES = ['Ayaan', 'Dhruv', 'Shaurya', 'Reyansh'];

const pax = (ADULT, CHILD = 0, INFANT = 0) => ({ ADULT, CHILD, INFANT });
const leg = (from, to, dayOffset = 0) => ({ from, to, dayOffset });

// carrier: 'LCC' | 'FSC' | undefined (any)
const CASES = {
    1: { title: 'Domestic one way, low-cost carrier (1 ADT)', legs: [leg('DEL', 'BOM')], pax: pax(1), carrier: 'LCC', flow: 'BOOK' },
    2: { title: 'Domestic one way, full-service carrier (2 ADT, 1 CHD, 1 INF)', legs: [leg('BOM', 'DEL')], pax: pax(2, 1, 1), carrier: 'FSC', flow: 'BOOK' },
    3: { title: 'Domestic round trip (1 ADT, 1 CHD, 1 INF)', legs: [leg('DEL', 'BLR'), leg('BLR', 'DEL', 3)], pax: pax(1, 1, 1), flow: 'BOOK' },
    4: { title: 'Domestic one way, connecting flight (1 ADT)', legs: [leg('DEL', 'COK')], pax: pax(1), connecting: true, flow: 'BOOK' },
    5: { title: 'International one way with passport (1 ADT)', legs: [leg('DEL', 'DXB')], pax: pax(1), flow: 'BOOK' },
    6: { title: 'International round trip with passport (2 ADT, 1 CHD, 1 INF)', legs: [leg('BOM', 'DXB'), leg('DXB', 'BOM', 4)], pax: pax(2, 1, 1), flow: 'BOOK' },
    7: { title: 'Multi city, domestic (DEL-BOM, BOM-BLR, BLR-DEL) (1 ADT)', legs: [leg('DEL', 'BOM'), leg('BOM', 'BLR', 2), leg('BLR', 'DEL', 4)], pax: pax(1), flow: 'BOOK' },
    8: { title: 'Hold booking, fare validate, then Confirm Hold (Domestic, 1 ADT)', legs: [leg('DEL', 'HYD')], pax: pax(1), flow: 'HOLD_CONFIRM' },
    9: { title: 'Hold booking, then Release PNR (Unhold) (Domestic, 1 ADT)', legs: [leg('HYD', 'DEL')], pax: pax(1), flow: 'HOLD_RELEASE' },
    10: { title: 'Seat, meal and baggage (SSR) booking (Domestic LCC, 1 ADT, 1 CHD)', legs: [leg('DEL', 'GOI')], pax: pax(1, 1), carrier: 'LCC', ssr: true, flow: 'BOOK' },
    11: { title: 'Booking with GST details (Domestic, 1 ADT)', legs: [leg('BOM', 'BLR')], pax: pax(1), gst: true, flow: 'BOOK' },
    12: { title: 'Fare rules displayed in our app (search and review flow)', legs: [leg('DEL', 'BOM')], pax: pax(1), flow: 'REVIEW_ONLY' },
    13: { title: 'Full cancellation: amendment charges, submit amendment, amendment details (Domestic, 1 ADT)', legs: [leg('BLR', 'BOM')], pax: pax(1), flow: 'BOOK', cancel: 'FULL' },
    14: { title: 'Partial cancellation of one traveller (Domestic, 2 ADT)', legs: [leg('DEL', 'CCU')], pax: pax(2), flow: 'BOOK', cancel: 'PARTIAL' },
};
const CLEANUP_TC = 15;

/* ---------------- helpers ---------------- */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addYears = (d, n) => new Date(d.getFullYear() + n, d.getMonth(), d.getDate());
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const RUN_DATE = ymd(new Date());
const OUT_DIR = path.join(os.homedir(), 'Downloads', `TravelForex TripJack Flight Certification ${RUN_DATE}`);
const CASES_DIR = path.join(OUT_DIR, 'FLIGHT API TEST CASES - LIVE RUN');

const writeJson = (dir, name, data) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data ?? null, null, 2));
};

// TripJack call that never throws: returns { ok, data }
const call = async (fn) => {
    try {
        const data = await fn();
        return { ok: data?.status?.success !== false, data };
    } catch (error) {
        return { ok: false, data: error.data || { error: error.message } };
    }
};
// UAT answers slowly (search / book often take more than 30 s)
const post = (p, body) => call(() => client.post(p, body, { service: 'flight', timeout: 120000 }));
// carriers that stay PENDING on UAT, so they are not used for bookings
const SKIP_CARRIERS = ['QP'];

const totalFare = (review) => Number(review?.totalPriceInfo?.totalFareDetail?.fC?.TF || 0);
const isLcc = (trip) => Boolean(trip?.sI?.[0]?.fD?.aI?.isLcc);
const tripPrice = (trip) => {
    const list = trip?.totalPriceList || [];
    return list.find((p) => p.fareIdentifier === 'PUBLISHED') || list[0];
};
const priceTF = (price) => Number(price?.fd?.ADULT?.fC?.TF || 0);
const tripLabel = (trip) => (trip?.sI || []).map((s) => `${s.fD?.aI?.code}${s.fD?.fN} ${s.da?.code}-${s.aa?.code}`).join(' / ');

/* ---------------- search -> review ---------------- */

const searchRequest = (tc, dates) => ({
    searchQuery: {
        cabinClass: 'ECONOMY',
        paxInfo: { ADULT: String(tc.pax.ADULT), CHILD: String(tc.pax.CHILD), INFANT: String(tc.pax.INFANT) },
        routeInfos: tc.legs.map((l, i) => ({
            fromCityOrAirport: { code: l.from },
            toCityOrAirport: { code: l.to },
            travelDate: dates[i],
        })),
        searchModifiers: tc.legs.length > 2
            ? { isDirectFlight: true, isConnectingFlight: true }
            : tc.connecting
            ? { isDirectFlight: false, isConnectingFlight: true }
            : { isDirectFlight: true, isConnectingFlight: false },
    },
});

// candidate priceId sets in cheapest-first order (one priceId per journey, or one COMBO)
const candidates = (tc, tripInfos) => {
    const keep = (trip) => {
        if (!tripPrice(trip)) return false;
        if ((trip.sI || []).some((seg) => SKIP_CARRIERS.includes(seg.fD?.aI?.code))) return false;
        if (tc.carrier === 'LCC' && !isLcc(trip)) return false;
        if (tc.carrier === 'FSC' && isLcc(trip)) return false;
        if (tc.connecting && (trip.sI || []).length < 2) return false;
        return true;
    };
    const sorted = (list) => (list || []).filter(keep).sort((a, b) => priceTF(tripPrice(a)) - priceTF(tripPrice(b)));

    if (tripInfos.COMBO?.length) {
        return sorted(tripInfos.COMBO).slice(0, 10).map((trip) => ({ priceIds: [tripPrice(trip).id], label: tripLabel(trip) }));
    }
    const keys = tc.legs.length === 1 ? ['ONWARD'] : tc.legs.length === 2 && tripInfos.RETURN ? ['ONWARD', 'RETURN'] : tc.legs.map((_, i) => String(i));
    const lists = keys.map((k) => sorted(tripInfos[k]));
    if (lists.some((l) => !l.length)) return [];
    return Array.from({ length: Math.min(10, Math.max(...lists.map((l) => l.length))) }, (_, i) => {
        const trips = lists.map((l) => l[Math.min(i, l.length - 1)]);
        return { priceIds: trips.map((t) => tripPrice(t).id), label: trips.map(tripLabel).join(' | ') };
    });
};

const findFare = async (n, tc, dates, log) => {
    const searchReq = searchRequest(tc, dates);
    // UAT search sometimes answers 504 (gateway timeout): retry a few times
    let search;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
        search = await post('/fms/v1/air-search-all', searchReq);
        if (search.data?.searchResult) break;
        log(`search attempt ${attempt} failed (${search.data?.status || search.data?.error || 'no result'}), retrying`);
        await sleep(20000);
    }
    const tripInfos = search.data?.searchResult?.tripInfos || {};
    const options = candidates(tc, tripInfos);
    log(`search: ${Object.entries(tripInfos).map(([k, v]) => `${k}=${v.length}`).join(', ') || 'no results'}; ${options.length} candidate(s)`);

    for (const option of options) {
        const reviewReq = { priceIds: option.priceIds };
        const review = await post('/fms/v1/review', reviewReq);
        if (!review.ok || !review.data?.bookingId || !totalFare(review.data)) {
            log(`review failed for ${option.label}: ${review.data?.errors?.[0]?.message || 'no bookingId'}`);
            continue;
        }
        if (tc.flow.startsWith('HOLD') && review.data.conditions?.isBA !== true) continue;
        let seat = null;
        if (tc.ssr) {
            seat = await post('/fms/v1/seat', { bookingId: review.data.bookingId });
            const ssrInfo = (review.data.tripInfos || []).flatMap((t) => t.sI || []).map((s) => s.ssrInfo || {});
            const hasMeal = ssrInfo.some((s) => s.MEAL?.length);
            const hasBag = ssrInfo.some((s) => s.BAGGAGE?.length);
            if (!seat.ok || !hasMeal || !hasBag) {
                log(`skip ${option.label}: seat map ${seat.ok ? 'ok' : 'missing'}, meal ${hasMeal}, baggage ${hasBag}`);
                continue;
            }
        }
        log(`picked ${option.label} -> ${review.data.bookingId} (INR ${totalFare(review.data)})`);
        return { searchReq, search, reviewReq, review, seat };
    }
    return { searchReq, search, notFound: true };
};

/* ---------------- travellers / SSR ---------------- */

const buildTravellers = (tc, review, firstTravel) => {
    const intl = review?.searchQuery?.isDomestic === false;
    const cond = review?.conditions || {};
    const needPassport = intl || Boolean(cond.pcs?.pm);
    const travel = new Date(firstTravel);
    let i = 0;
    const one = (pt, ti, fN, dob) => {
        const t = { ti, pt, fN, lN: LAST_NAME };
        if (pt === 'INFANT' || intl || cond.dob?.adobr || cond.dob?.cdobr) t.dob = dob;
        if (needPassport) {
            Object.assign(t, {
                pNum: `${PASSPORT_BASE.slice(0, -1)}${i}`,
                eD: '2033-12-31',
                pNat: 'IN',
                pid: '2023-01-10',
                dob,
            });
        }
        i += 1;
        return t;
    };
    const list = [
        ...Array.from({ length: tc.pax.ADULT }, (_, k) => one('ADULT', 'Mr', ADULT_NAMES[k], `198${k + 4}-04-12`)),
        ...Array.from({ length: tc.pax.CHILD }, (_, k) => one('CHILD', 'Master', CHILD_NAMES[k], ymd(addYears(travel, -6)))),
        ...Array.from({ length: tc.pax.INFANT }, (_, k) => one('INFANT', 'Master', INFANT_NAMES[k], ymd(addDays(addYears(travel, -1), -10)))),
    ];
    if (cond.ipa || intl) list[0].pan = PAN; // PAN on the lead traveller when the airline asks
    return list;
};

// first free seat + first meal + first baggage on the first segment for every non-infant
const addSsr = (travellers, review, seatMap) => {
    const segments = (review.tripInfos || []).flatMap((t) => t.sI || []);
    const seg = segments.find((s) => s.ssrInfo?.MEAL?.length && s.ssrInfo?.BAGGAGE?.length) || segments[0];
    const seats = seatMap?.tripSeatMap?.tripSeat?.[seg.id]?.sInfo || [];
    const free = seats.filter((s) => !s.isBooked && s.seatNo);
    let extra = 0;
    travellers.filter((t) => t.pt !== 'INFANT').forEach((t, k) => {
        const meal = seg.ssrInfo.MEAL[0];
        const bag = seg.ssrInfo.BAGGAGE[0];
        t.ssrMealInfos = [{ key: seg.id, code: meal.code }];
        t.ssrBaggageInfos = [{ key: seg.id, code: bag.code }];
        extra += Number(meal.amount || 0) + Number(bag.amount || 0);
        if (free[k]) {
            t.ssrSeatInfos = [{ key: seg.id, code: free[k].seatNo }];
            extra += Number(free[k].amount || 0);
        }
    });
    return extra;
};

/* ---------------- booking details / cancel ---------------- */

const bookingStatus = (detail) => detail?.order?.status || null;
const pnrsOf = (detail) => [...new Set((detail?.itemInfos?.AIR?.travellerInfos || [])
    .flatMap((t) => Object.values(t.pnrDetails || {})).filter(Boolean))];
const ticketsOf = (detail) => [...new Set((detail?.itemInfos?.AIR?.travellerInfos || [])
    .flatMap((t) => Object.values(t.ticketNumberDetails || {})).filter(Boolean))];

const detailReq = (bookingId) => ({ bookingId, requirePaxPricing: true });
const pollDetail = async (bookingId, done, timeoutMs = 150000) => {
    const started = Date.now();
    let last = null;
    while (Date.now() - started < timeoutMs) {
        last = await post('/oms/v1/booking-details', detailReq(bookingId));
        if (done(bookingStatus(last.data))) return last;
        await sleep(5000);
    }
    return last;
};
const SETTLED = ['SUCCESS', 'ON_HOLD', 'FAILED', 'ABORTED', 'CANCELLED', 'UNCONFIRMED'];
const CANCEL_SETTLED = ['CANCELLED', 'ABORTED', 'FAILED', 'UNCONFIRMED'];
const AMENDMENT_OPEN = ['REQUESTED', 'ASSIGNED', 'PENDING', 'PROCESSING', 'PAYMENT_PENDING'];

// release a hold: /oms/v1/air/unhold
const releaseHold = async (dir, bookingId, pnrs, step, prefix = '') => {
    const req = { bookingId, pnrs };
    const res = await post('/oms/v1/air/unhold', req);
    if (dir) {
        writeJson(dir, `${prefix}TJ test Flight Release Hold (Unhold) Request.json`, req);
        writeJson(dir, `${prefix}TJ test Flight Release Hold (Unhold) Response.json`, res.data);
    }
    step('release hold', res.ok);
    return res;
};

// cancellation = amendment: charges -> submit -> amendment details -> booking details
const cancelBooking = async (dir, bookingId, detail, step, { partial = false, prefix = '' } = {}) => {
    const base = { bookingId, type: 'CANCELLATION', remarks: 'Travel Forex certification test cancellation' };
    if (partial) {
        const travellers = detail?.itemInfos?.AIR?.travellerInfos || [];
        const trips = (detail?.itemInfos?.AIR?.tripInfos || []).map((trip) => {
            const segs = trip.sI || [];
            return {
                src: segs[0]?.da?.code,
                dest: segs[segs.length - 1]?.aa?.code,
                departureDate: String(segs[0]?.dt || '').slice(0, 10),
                travellers: travellers.slice(-1).map((t) => ({ fn: t.fN, ln: t.lN })),
            };
        });
        base.trips = trips;
    }
    const save = (name, data) => dir && writeJson(dir, `${prefix}${name}`, data);

    const charges = await post('/oms/v1/air/amendment/amendment-charges', base);
    save('TJ test Flight Amendment Charges Request.json', base);
    save('TJ test Flight Amendment Charges Response.json', charges.data);
    const noAutoCancel = charges.data?.errors?.[0]?.errCode === '2563';
    step('amendment charges', charges.ok || noAutoCancel, noAutoCancel ? 'UAT: supplier auto-cancellation not enabled, charges given offline' : '');

    const submit = await post('/oms/v1/air/amendment/submit-amendment', base);
    save('TJ test Flight Submit Amendment (Cancellation) Request.json', base);
    save('TJ test Flight Submit Amendment (Cancellation) Response.json', submit.data);
    step('submit amendment', submit.ok, submit.data?.amendmentId);

    let amendment = null;
    const amendmentId = submit.data?.amendmentId;
    if (amendmentId) {
        const req = { amendmentId };
        const started = Date.now();
        do {
            amendment = await post('/oms/v1/air/amendment/amendment-details', req);
            if (!AMENDMENT_OPEN.includes(amendment.data?.amendmentStatus)) break;
            await sleep(10000);
        } while (Date.now() - started < 120000);
        save('TJ test Flight Amendment Details Request.json', req);
        save('TJ test Flight Amendment Details Response.json', amendment.data);
        step('amendment details', amendment.ok, amendment.data?.amendmentStatus);
    }

    const after = await post('/oms/v1/booking-details', detailReq(bookingId));
    save('TJ test Flight booking detail after cancel Request.json', detailReq(bookingId));
    save('TJ test Flight booking detail after cancel Response.json', after.data);
    return { submit, amendment, status: bookingStatus(after.data), amendmentStatus: amendment?.data?.amendmentStatus || null };
};

/* ---------------- one test case ---------------- */

const runCase = async (n, ledger) => {
    const tc = CASES[n];
    const dir = path.join(CASES_DIR, `Test Case ${n}`);
    const log = (msg) => console.log(`  [TC ${n}] ${msg}`);
    // CERT_START_DAYS moves the dates when a re-run would duplicate an earlier test booking
    const start = addDays(new Date(), Number(process.env.CERT_START_DAYS || 30) + (n - 1) * 2);
    const dates = tc.legs.map((l) => ymd(addDays(start, l.dayOffset)));
    const result = { n, title: tc.title, steps: [], bookingId: null, flight: null, outcome: 'FAILED' };
    const step = (name, ok, note = '') => result.steps.push(`${name}: ${ok ? 'OK' : 'FAILED'}${note ? ` (${note})` : ''}`);

    console.log(`\n=== Test Case ${n}: ${tc.title}`);
    const found = await findFare(n, tc, dates, log);
    writeJson(dir, 'TJ test Flight Search Request.json', found.searchReq);
    writeJson(dir, 'TJ test Flight Search Response.json', found.search.data);
    if (found.notFound) {
        step('search / review', false, 'no fare matched this case on UAT');
        return result;
    }
    const { review } = found;
    writeJson(dir, 'TJ test Flight Review Request.json', found.reviewReq);
    writeJson(dir, 'TJ test Flight Review Response.json', review.data);
    const bookingId = review.data.bookingId;
    result.flight = (review.data.tripInfos || []).map(tripLabel).join(' | ');
    step('search / review', true, result.flight);

    // fare rules: search flow (priceId) and review flow (bookingId)
    const ruleSearchReq = { id: found.reviewReq.priceIds[0], flowType: 'SEARCH' };
    const ruleReviewReq = { id: bookingId, flowType: 'REVIEW' };
    const ruleSearch = await post('/fms/v2/farerule', ruleSearchReq);
    const ruleReview = await post('/fms/v2/farerule', ruleReviewReq);
    writeJson(dir, 'TJ test Flight Fare Rule (Search) Request.json', ruleSearchReq);
    writeJson(dir, 'TJ test Flight Fare Rule (Search) Response.json', ruleSearch.data);
    writeJson(dir, 'TJ test Flight Fare Rule (Review) Request.json', ruleReviewReq);
    writeJson(dir, 'TJ test Flight Fare Rule (Review) Response.json', ruleReview.data);
    step('fare rule', ruleSearch.ok || ruleReview.ok);

    if (tc.flow === 'REVIEW_ONLY') {
        writeJson(dir, 'UI EVIDENCE - README.md', [
            '# TC 12 - Fare rules displayed in our app',
            '',
            'Fare rules from `/fms/v2/farerule` (search flow with the priceId, review flow with the bookingId) are shown to the customer:',
            '',
            '- Flight results page: fare details / rules per fare option (cancellation and date change charges).',
            '- Review page, before payment: cancellation and date change fees, baggage allowance and refundable / non-refundable tag.',
            '- E-ticket PDF and My bookings: baggage and fare type of the booked fare.',
            '',
            `Values from this run: bookingId = ${bookingId}, priceId = ${ruleSearchReq.id}, flight = ${result.flight}`,
            '',
            'Screenshots: UI_evidence_fare_rules.png in this folder.',
        ].join('\n'));
        result.outcome = result.steps.every((s) => s.includes(': OK')) ? 'OK' : 'FAILED';
        return result;
    }

    // travellers (+ SSR) and amount
    const travellerInfo = buildTravellers(tc, review.data, dates[0]);
    let amount = totalFare(review.data);
    if (tc.ssr) {
        writeJson(dir, 'TJ test Flight Seat Map Request.json', { bookingId });
        writeJson(dir, 'TJ test Flight Seat Map Response.json', found.seat.data);
        amount += addSsr(travellerInfo, review.data, found.seat.data);
    }
    amount = round2(amount);

    const isHold = tc.flow.startsWith('HOLD');
    const payload = {
        bookingId,
        ...(!isHold && { paymentInfos: [{ amount }] }),
        travellerInfo,
        deliveryInfo: { emails: [EMAIL], contacts: [PHONE] },
        ...(tc.gst && { gstInfo: { ...GST, email: EMAIL, mobile: PHONE, address: 'New Delhi' } }),
    };
    const label = isHold ? 'Hold' : 'Book';
    // hold = book without paymentInfos (allowed when review conditions.isBA = true)
    const placed = await post('/oms/v1/air/book', payload);
    writeJson(dir, `TJ test Flight ${label} Request.json`, payload);
    writeJson(dir, `TJ test Flight ${label} Response.json`, placed.data);
    result.bookingId = bookingId;
    let detail = await pollDetail(bookingId, (s) => SETTLED.includes(s), placed.ok ? 150000 : 90000);
    const created = ['SUCCESS', 'ON_HOLD', 'PENDING'].includes(bookingStatus(detail?.data));
    step(label.toLowerCase(), placed.ok || created, placed.ok ? `INR ${amount}` : (created ? 'response timed out, booking created' : placed.data?.errors?.[0]?.message || placed.data?.error));
    if (!placed.ok && !created) return result;
    writeJson(dir, 'TJ test Flight booking detail Request.json', detailReq(bookingId));
    writeJson(dir, 'TJ test Flight booking detail Response.json', detail?.data);
    let status = bookingStatus(detail?.data);
    step('booking detail', ['SUCCESS', 'ON_HOLD'].includes(status), `${status}; PNR ${pnrsOf(detail?.data).join(', ') || '-'}`);
    const row = { tc: n, bookingId, status, pnrs: pnrsOf(detail?.data) };
    ledger.push(row);

    if (tc.flow === 'HOLD_CONFIRM' && status === 'ON_HOLD') {
        // same traveller payload as the hold, with the amount to pay (as the app sends it)
        const fvReq = { ...payload, paymentInfos: [{ amount }] };
        const fv = await post('/oms/v1/air/book/fare-validate', fvReq);
        writeJson(dir, 'TJ test Flight Fare Validate Request.json', fvReq);
        writeJson(dir, 'TJ test Flight Fare Validate Response.json', fv.data);
        step('fare validate', fv.ok);
        const confirmAmount = round2(totalFare(fv.data) || amount);
        const confirmReq = { bookingId, paymentInfos: [{ amount: confirmAmount }] };
        const confirmed = await post('/oms/v1/air/confirm-book', confirmReq);
        writeJson(dir, 'TJ test Flight Confirm Hold Booking Request.json', confirmReq);
        writeJson(dir, 'TJ test Flight Confirm Hold Booking Response.json', confirmed.data);
        step('confirm hold', confirmed.ok, confirmed.ok ? '' : confirmed.data?.errors?.[0]?.message);
        detail = await pollDetail(bookingId, (s) => s && s !== 'ON_HOLD' && SETTLED.includes(s));
        writeJson(dir, 'TJ test Flight booking detail after confirm Request.json', detailReq(bookingId));
        writeJson(dir, 'TJ test Flight booking detail after confirm Response.json', detail?.data);
        status = bookingStatus(detail?.data);
        step('booking detail after confirm', status === 'SUCCESS', `${status}; tickets ${ticketsOf(detail?.data).join(', ') || 'PNR only (LCC)'}`);
    }

    if (tc.flow === 'HOLD_RELEASE' && status === 'ON_HOLD') {
        await releaseHold(dir, bookingId, row.pnrs, step);
        detail = await pollDetail(bookingId, (s) => CANCEL_SETTLED.includes(s), 90000);
        writeJson(dir, 'TJ test Flight booking detail after release Request.json', detailReq(bookingId));
        writeJson(dir, 'TJ test Flight booking detail after release Response.json', detail?.data);
        status = bookingStatus(detail?.data);
        step('booking detail after release', CANCEL_SETTLED.includes(status), status);
    }

    if (tc.cancel && status === 'SUCCESS') {
        const res = await cancelBooking(dir, bookingId, detail?.data, step, { partial: tc.cancel === 'PARTIAL' });
        status = res.status;
        row.amendmentStatus = res.amendmentStatus;
        if (tc.cancel === 'FULL') row.cancelSubmitted = Boolean(res.submit.ok);
    }

    row.status = status;
    result.outcome = result.steps.every((s) => s.includes(': OK')) ? 'OK' : 'FAILED';
    result.finalStatus = status;
    result.pnrs = pnrsOf(detail?.data);
    return result;
};

/* ---------------- run ---------------- */

const zipFolder = async (folder, zipPath) => {
    const zip = new JSZip();
    const walk = (dir, prefix) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
        const full = path.join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(full, rel);
        else zip.file(rel, fs.readFileSync(full));
    });
    walk(folder, path.basename(folder));
    fs.writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
};

const cleanupOk = (c) => CANCEL_SETTLED.includes(c.statusAfter) || c.amendmentSubmitted;

const writeReadme = (results, cleanup) => {
    const icon = (r) => (r.outcome === 'OK' ? 'PASS' : 'FAIL');
    const lines = [
        '# Travel Forex - TripJack Air (Flight) API Certification - UAT run',
        '',
        `Generated on **${RUN_DATE}** against the TripJack UAT (apitest) environment.`,
        '',
        '| TC | Scenario | Booking ID | PNR | Final status | Result |',
        '|----|----------|------------|-----|--------------|--------|',
        ...results.map((r) => `| ${r.n} | ${r.title} | ${r.bookingId || '-'} | ${(r.pnrs || []).join(', ') || '-'} | ${r.finalStatus || '-'} | ${icon(r)} |`),
        ...(cleanup ? [`| ${CLEANUP_TC} | Cancel / release all test bookings and show their Booking Detail | ${cleanup.length} booking(s) | - | ${[...new Set(cleanup.map((c) => c.statusAfter))].join(', ')} | ${cleanup.every(cleanupOk) ? 'PASS' : 'FAIL'} |`] : []),
        '',
        '## Steps per test case',
        '',
        ...results.flatMap((r) => [`**TC ${r.n}** - ${r.flight || 'no flight'}`, ...r.steps.map((s) => `- ${s}`), '']),
        '## Test identities (test data only)',
        '',
        `- Lead traveller PAN (when the airline asks): \`${PAN}\``,
        `- GST: \`${GST.gstNumber}\` / ${GST.registeredName} (TC 11)`,
        `- Passport: \`${PASSPORT_BASE}\` series, expiry 2033-12-31, nationality IN (TC 5, 6)`,
        `- Contact: ${EMAIL}, +91 ${PHONE}`,
        '',
        '## Folder structure',
        '',
        'Each `Test Case N/` folder holds the request / response JSON of every call:',
        '',
        '- `TJ test Flight Search` - `/fms/v1/air-search-all`',
        '- `TJ test Flight Fare Rule (Search / Review)` - `/fms/v2/farerule` (flowType SEARCH with priceId, REVIEW with bookingId)',
        '- `TJ test Flight Review` - `/fms/v1/review`',
        '- `TJ test Flight Seat Map` - `/fms/v1/seat` (TC 10)',
        '- `TJ test Flight Book` - `/oms/v1/air/book` with `paymentInfos` (instant ticketing)',
        '- `TJ test Flight Hold` - `/oms/v1/air/book` without `paymentInfos` (TC 8, 9; only when review `conditions.isBA` is true)',
        '- `TJ test Flight Fare Validate` - `/oms/v1/air/book/fare-validate` (TC 8, before confirm)',
        '- `TJ test Flight Confirm Hold Booking` - `/oms/v1/air/confirm-book` (TC 8)',
        '- `TJ test Flight Release Hold (Unhold)` - `/oms/v1/air/unhold` (TC 9)',
        '- `TJ test Flight Amendment Charges` - `/oms/v1/air/amendment/amendment-charges` (TC 13, 14)',
        '- `TJ test Flight Submit Amendment (Cancellation)` - `/oms/v1/air/amendment/submit-amendment` (TC 13, 14)',
        '- `TJ test Flight Amendment Details` - `/oms/v1/air/amendment/amendment-details` (TC 13, 14)',
        '- `TJ test Flight booking detail` - `/oms/v1/booking-details` (also after confirm / release / cancel)',
        '',
        '## Notes',
        '',
        '- Payment amount sent with Book / Confirm-Hold is the review `totalPriceInfo.totalFareDetail.fC.TF` plus the selected SSR prices (TC 10).',
        '- Traveller documents follow the review `conditions`: date of birth for infants (and all travellers on international flights), passport on international flights, PAN on the lead traveller when required.',
        '- Low-cost carriers do not issue separate ticket numbers; the airline PNR is the ticket.',
        '- TC 14 cancels one traveller only (`trips[].travellers`); the other traveller stays booked until the cleanup step.',
        '- UAT: `amendment-charges` answers errCode 2563 (auto-cancellation not enabled for the UAT supplier); the cancellation is still raised with `submit-amendment` and tracked with `amendment-details`.',
        '- Bookings whose Book response timed out on UAT were checked with Booking Detail and are cancelled in the cleanup step as well.',
        `- TC ${CLEANUP_TC}: every test booking still active is cancelled (amendment) or released (hold); its Booking Detail response is in the Test Case ${CLEANUP_TC} folder.`,
        '',
        `Contact: ${EMAIL}`,
    ];
    writeJson(CASES_DIR, 'README.md', lines.join('\n'));
};

(async () => {
    const cfg = await tripJackConfigService.getConfig();
    if (!/apitest/i.test(cfg.flightBaseUrl || '')) {
        throw new Error(`Refusing to run: TripJack flight URL is not the UAT (apitest) one (environment ${cfg.environment}). This script creates bookings.`);
    }

    const args = (process.argv[2] || '').split(',').map(Number).filter(Boolean);
    const only = args.filter((n) => CASES[n]);
    const numbers = args.length ? only : Object.keys(CASES).map(Number);
    const runCleanup = !args.length || args.includes(CLEANUP_TC);
    fs.mkdirSync(CASES_DIR, { recursive: true });

    // keep results / bookings of earlier runs (re-running one case updates only that row)
    const resultsFile = path.join(OUT_DIR, 'run-results.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(resultsFile, 'utf8')); } catch { saved = {}; }
    const ledger = (saved.ledger || []).filter((r) => r.orphan || !numbers.includes(r.tc));

    const results = [];
    for (const n of numbers) {
        try {
            results.push(await runCase(n, ledger));
        } catch (error) {
            console.error(`  [TC ${n}] crashed:`, error.message);
            results.push({ n, title: CASES[n].title, steps: [`crashed: ${error.message}`], outcome: 'FAILED' });
        }
        console.log(`  [TC ${n}] ${results[results.length - 1].outcome}`);
    }

    // cleanup: cancel / release every booking still active, then save each booking's detail
    let cleanup = saved.cleanup || null;
    if (runCleanup) {
        const dirC = path.join(CASES_DIR, `Test Case ${CLEANUP_TC}`);
        const noop = () => {};
        cleanup = [];
        for (const row of ledger) {
            const current = await post('/oms/v1/booking-details', detailReq(row.bookingId));
            const status = bookingStatus(current.data);
            const entry = { testCase: row.tc, bookingId: row.bookingId, statusBefore: status };
            const prefix = `TC ${row.tc} ${row.bookingId} - `;
            if (status === 'ON_HOLD') {
                console.log(`  [TC ${CLEANUP_TC}] releasing hold ${row.bookingId} (TC ${row.tc})`);
                const res = await releaseHold(dirC, row.bookingId, pnrsOf(current.data), noop, prefix);
                entry.releaseResponse = res.data;
            } else if (status === 'SUCCESS' && !row.cancelSubmitted) {
                console.log(`  [TC ${CLEANUP_TC}] cancelling ${row.bookingId} (TC ${row.tc})`);
                const res = await cancelBooking(dirC, row.bookingId, current.data, noop, { prefix });
                entry.amendmentSubmitted = Boolean(res.submit.ok);
                entry.amendmentStatus = res.amendmentStatus;
                row.cancelSubmitted = entry.amendmentSubmitted;
            } else if (row.cancelSubmitted) {
                entry.amendmentSubmitted = true;
            }
            cleanup.push(entry);
        }
        await sleep(30000);
        for (const entry of cleanup) {
            const detail = await post('/oms/v1/booking-details', detailReq(entry.bookingId));
            entry.statusAfter = bookingStatus(detail.data);
            writeJson(dirC, `TJ test Flight booking detail Request - TC ${entry.testCase} ${entry.bookingId}.json`, detailReq(entry.bookingId));
            writeJson(dirC, `TJ test Flight booking detail Response - TC ${entry.testCase} ${entry.bookingId}.json`, detail.data);
            const row = ledger.find((r) => r.bookingId === entry.bookingId);
            if (row) row.status = entry.statusAfter;
            console.log(`  [TC ${CLEANUP_TC}] TC ${entry.testCase} ${entry.bookingId}: ${entry.statusBefore} -> ${entry.statusAfter}`);
        }
        cleanup.sort((a, b) => a.testCase - b.testCase);
        writeJson(dirC, 'cleanup_summary.json', {
            bookings: cleanup.map((c) => ({ testCase: c.testCase, bookingId: c.bookingId, before: c.statusBefore, after: c.statusAfter, amendmentStatus: c.amendmentStatus || null })),
            count: cleanup.length,
            details: cleanup,
        });
    }

    const merged = { ...(saved.results || {}) };
    results.forEach((r) => { merged[r.n] = r; });
    fs.writeFileSync(resultsFile, JSON.stringify({ results: merged, ledger, cleanup }, null, 2));
    writeReadme(Object.values(merged).sort((x, y) => x.n - y.n), cleanup);
    const zipPath = path.join(os.homedir(), 'Downloads', `TravelForex_TripJack_Flight_Certification_${RUN_DATE}.zip`);
    await zipFolder(CASES_DIR, zipPath);

    console.log('\n================ SUMMARY ================');
    results.forEach((r) => console.log(`TC ${r.n}: ${r.outcome}  ${r.bookingId || ''} ${r.finalStatus || ''}  - ${r.title}`));
    if (cleanup) console.log(`TC ${CLEANUP_TC}: ${cleanup.length} booking(s) cleaned up`);
    console.log(`\nFolder: ${OUT_DIR}\nZIP:    ${zipPath}`);
    process.exit(results.every((r) => r.outcome === 'OK') ? 0 : 1);
})().catch((error) => {
    console.error('Certification run failed:', error.message);
    process.exit(1);
});
