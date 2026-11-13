/**
 * TripJack hotel API (v3) certification run — UAT only.
 *
 *   node seeds/tripjack_hotel_certification.js          # all test cases (1-14)
 *   node seeds/tripjack_hotel_certification.js 2,4      # only these cases
 *
 * Runs TripJack's certification test cases against the TEST account, saves
 * every request / response in TripJack's folder format
 * ("Test Case N/TJ test Hotel Book Request.json", ...) and zips it in Downloads.
 * It creates real bookings on the test account, so it refuses to run when the
 * configured TripJack URLs are not the apitest (UAT) ones.
 *
 * Optional env: CERT_EMAIL, CERT_PHONE, CERT_PAN, CERT_CORPORATE_PAN, CERT_PASSPORT
 */
require('dotenv').config();

const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');
const { literal } = require('sequelize');
const container = require('../src/container');

const { tripJackClient: client, tripJackHotelService: hotelService, tripJackConfigService } = container.services;
const { TripJackHotelIndex } = container.models;

/* ---------------- test identities (dummy, UAT only) ---------------- */

const EMAIL = process.env.CERT_EMAIL || 'info@travel-forex.com';
const PHONE = process.env.CERT_PHONE || '9999457020';
const PAN = process.env.CERT_PAN || 'AAAPV1234K';
const CORPORATE_PAN = process.env.CERT_CORPORATE_PAN || 'AAACT1234K';
const PASSPORT = { pNum: process.env.CERT_PASSPORT || 'T8237561', pDoE: '2033-12-31', dob: '1988-04-12', nationality: '231' };
const LAST_NAME = process.env.CERT_LAST_NAME || 'Verma'; // TripJack checks PAN holder surname
const ADULT_NAMES = ['Rohan', 'Aditya', 'Karan', 'Vikram', 'Sanjay', 'Rahul', 'Amit', 'Nikhil', 'Varun', 'Manish', 'Deepak', 'Gaurav', 'Ankit', 'Tarun', 'Mohit', 'Arjun', 'Kunal', 'Rajat'];
const CHILD_NAMES = ['Aarav', 'Vihaan', 'Ishaan', 'Kabir', 'Reyansh', 'Ayaan', 'Dhruv', 'Shaurya'];

const DOMESTIC_CITIES = ['NEW DELHI', 'MUMBAI', 'CHENNAI', 'BENGALURU', 'JAIPUR', 'KOLKATA'];
// TripJack UAT test hotels outside India (Dubai, Colombo, ...): not in our India-only name index
const INTERNATIONAL_HIDS = [
    100000006984, 100000006869, 100000006756, 100000006550, 100000006625, 100000006673, 100000006452, 100000006431,
    100000000004, 100000000065, 100000000106, 100000000115, 100000002784, 100000003236, 100000003248, 100000006963,
    100000006123, 100000006119, 100000006117, 100000006118, 100000006121, 100000006122, 100000006124, 100000006125,
    100000006126, 100000006127, 100000006128, 100000006107,
].map(String);

const room = (adults, childAge = []) => ({ adults, ...(childAge.length && { children: childAge.length, childAge }) });

const CASES = {
    // hold deadline is weeks away on UAT, so the unconfirmed hold is cancelled instead of waiting
    1: { title: 'Auto cancellation of ON HOLD booking, unconfirmed case (Domestic, 1A, 1 room)', region: 'D', rooms: [room(1)], flow: 'HOLD', refundable: true, cancel: true },
    2: { title: 'Instant booking (Domestic, 4A/2C, 1 room)', region: 'D', rooms: [room(4, [2, 3])], flow: 'BOOK' },
    3: { title: 'Hold then Confirm-Hold (Domestic, 3 rooms)', region: 'D', rooms: [room(2, [2, 3]), room(3, [2]), room(2, [2])], flow: 'HOLD_CONFIRM', refundable: true },
    4: { title: 'Book within cancellation deadline + cancel (Domestic, 5 rooms)', region: 'D', rooms: [room(1, [2, 3]), room(2, [2]), room(1, [2]), room(1), room(1)], flow: 'BOOK', refundable: true, cancel: true },
    5: { title: 'Book outside cancellation deadline (non-refundable) + cancel (International, 4A/2C, 1 room)', region: 'I', rooms: [room(4, [2, 3])], flow: 'BOOK', refundable: false, cancel: true },
    6: { title: 'Cancel ON HOLD (International, 3 rooms)', region: 'I', rooms: [room(2, [2, 3]), room(3, [2]), room(2, [2])], flow: 'HOLD', refundable: true, cancel: true },
    7: { title: 'Instant booking (International, 5 rooms)', region: 'I', rooms: [room(1, [2, 3]), room(2, [2]), room(1, [2]), room(1), room(1)], flow: 'BOOK' },
    8: { title: 'Instant booking (International, 3A + 3A, 2 rooms)', region: 'I', rooms: [room(3), room(3)], flow: 'BOOK' },
    9: { title: 'Cancellation rules displayed in our app', region: 'D', rooms: [room(1)], flow: 'REVIEW_ONLY', refundable: true },
    10: { title: 'Same PAN across all rooms (Indian, 2 rooms)', region: 'D', rooms: [room(2, [5]), room(2)], flow: 'BOOK', cancel: true },
    11: { title: 'Same PAN for all guests in one room (Indian, 2A/1C)', region: 'D', rooms: [room(2, [6])], flow: 'BOOK', cancel: true },
    12: { title: 'Booking with PASSPORT (Non-Indian nationality, 2A/1C)', region: 'D', rooms: [room(2, [7])], flow: 'BOOK', nationality: '231', passport: true, cancel: true },
    13: { title: 'Booking with Corporate PAN (Indian, 2A/1C)', region: 'D', rooms: [room(2, [8])], flow: 'BOOK', pan: CORPORATE_PAN, cancel: true },
};

/* ---------------- helpers ---------------- */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const RUN_DATE = ymd(new Date());
const OUT_DIR = path.join(os.homedir(), 'Downloads', `TravelForex TripJack Hotel Certification ${RUN_DATE}`);
const CASES_DIR = path.join(OUT_DIR, 'HOTEL API TEST CASES - LIVE RUN');

const writeJson = (dir, name, data) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2));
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

const domesticHids = async (city) => {
    const rows = await TripJackHotelIndex.findAll({
        where: { cityName: city },
        attributes: ['tjHotelId'],
        order: [[literal('LENGTH("tjHotelId")'), 'ASC'], ['tjHotelId', 'ASC']],
        limit: 100,
        raw: true,
    });
    return rows.map((row) => String(row.tjHotelId));
};

// guests per room; lead = first adult of each room (unique first names across the booking)
const buildRooms = (tc) => {
    let a = 0;
    let c = 0;
    return tc.rooms.map((r) => {
        const adults = Array.from({ length: r.adults }, (_, i) => {
            const t = { ti: 'Mr', pt: 'ADULT', fN: ADULT_NAMES[a++ % ADULT_NAMES.length], lN: LAST_NAME };
            if (i === 0) t.isLeadGuest = true;
            if (tc.passport) Object.assign(t, PASSPORT);
            else t.pan = tc.pan || PAN;
            return t;
        });
        const children = (r.childAge || []).map((age) => ({ ti: 'Master', pt: 'CHILD', fN: CHILD_NAMES[c++ % CHILD_NAMES.length], lN: LAST_NAME, age }));
        return { travellerInfo: [...adults, ...children] };
    });
};

const bookingStatus = (detail) => detail?.order?.status || null;

// book / hold / cancel are processed asynchronously: poll booking details until it settles
const pollDetail = async (bookingId, done, timeoutMs = 150000) => {
    const started = Date.now();
    let last = null;
    while (Date.now() - started < timeoutMs) {
        last = await call(() => hotelService.getBookingDetails({ bookingId }));
        if (done(bookingStatus(last.data))) return last;
        await sleep(5000);
    }
    return last;
};
const SETTLED = ['SUCCESS', 'ON_HOLD', 'FAILED', 'ABORTED', 'CANCELLED', 'CANCELLATION_PENDING', 'UNCONFIRMED'];
const CANCEL_SETTLED = ['CANCELLED', 'CANCELLATION_PENDING', 'FAILED', 'ABORTED'];

/* ---------------- one test case ---------------- */

// search -> pricing -> review until an option matches the case (refundable / hold)
const findOption = async (n, tc, dates, log) => {
    const nationality = tc.nationality || '106';
    const base = { checkIn: dates.checkIn, checkOut: dates.checkOut, rooms: tc.rooms, currency: 'INR', nationality };
    const hidSets = tc.region === 'I'
        ? [{ label: 'international test hotels', hids: INTERNATIONAL_HIDS }]
        : await Promise.all(DOMESTIC_CITIES.map(async (city) => ({ label: city, hids: await domesticHids(city) })));

    for (const set of hidSets) {
        if (!set.hids.length) continue;
        const correlationId = `travelforex-tc${n}-${Date.now()}`;
        // timeoutMs is mandatory in search and detail (pricing) requests
        const searchReq = { ...base, correlationId, hids: set.hids.map(Number), timeoutMs: 30000 };
        const search = await call(() => client.post('/hms/v3/hotel/listing', searchReq, { service: 'hotel' }));
        const hotels = search.data?.hotels || search.data?.data?.hotels || [];
        log(`search ${set.label}: ${hotels.length} hotels`);

        for (const hotel of hotels.slice(0, 8)) {
            const pricingReq = { ...base, hid: String(hotel.hotelId), correlationId, timeoutMs: 30000 };
            const pricing = await call(() => client.post('/hms/v3/hotel/pricing', pricingReq, { service: 'hotel' }));
            const options = (pricing.data?.options || []).filter((o) => (o.roomInfo || []).length === tc.rooms.length);
            const ordered = tc.refundable === undefined
                ? options
                : options.filter((o) => (o.cancellation?.isRefundable ?? tc.refundable) === tc.refundable);

            for (const option of ordered.slice(0, 3)) {
                const reviewReq = { correlationId, optionId: option.optionId, reviewHash: pricing.data.reviewHash, hid: String(hotel.hotelId) };
                const review = await call(() => client.post('/hms/v3/hotel/review', reviewReq, { service: 'hotel' }));
                const opt = review.data?.option;
                if (!review.ok || !review.data?.bookingId || !opt) continue;
                if (tc.refundable !== undefined && opt.cancellation?.isRefundable !== tc.refundable) continue;
                if (tc.flow.startsWith('HOLD') && review.data.onholdAllowed !== true) continue;
                if (tc.passport && opt.compliance?.panRequired === true) continue;
                log(`picked ${hotel.name} (${hotel.hotelId}) option ${option.optionId}`);
                return { searchReq, search, pricingReq, pricing, reviewReq, review };
            }
        }
    }
    return null;
};

const runCase = async (n, ledger) => {
    const tc = CASES[n];
    const dir = path.join(CASES_DIR, `Test Case ${n}`);
    const log = (msg) => console.log(`  [TC ${n}] ${msg}`);
    // CERT_START_DAYS moves the dates when a re-run would duplicate an earlier test booking
    const checkIn = addDays(new Date(), Number(process.env.CERT_START_DAYS || 35) + (n - 1) * 5);
    const dates = { checkIn: ymd(checkIn), checkOut: ymd(addDays(checkIn, 1)) };
    const result = { n, title: tc.title, steps: [], bookingId: null, hotel: null, outcome: 'FAILED' };
    const step = (name, ok, note = '') => result.steps.push(`${name}: ${ok ? 'OK' : 'FAILED'}${note ? ` (${note})` : ''}`);

    console.log(`\n=== Test Case ${n}: ${tc.title}`);
    const found = await findOption(n, tc, dates, log);
    if (!found) {
        step('search / pricing / review', false, 'no available option matched this case on UAT');
        return result;
    }

    const { review } = found;
    writeJson(dir, 'TJ test Hotel Search Request.json', found.searchReq);
    writeJson(dir, 'TJ test Hotel Search Response.json', found.search.data);
    writeJson(dir, 'TJ test hotelDetail-search Request.json', found.pricingReq);
    writeJson(dir, 'TJ test hotelDetail-search Response.json', found.pricing.data);
    writeJson(dir, 'TJ test Hotel review Request.json', found.reviewReq);
    writeJson(dir, 'TJ test Hotel review Response.json', review.data);
    writeJson(dir, 'TJ test Hotel cancellation policy Request.json', {
        hid: found.reviewReq.hid,
        optionId: found.reviewReq.optionId,
        reviewHash: found.reviewReq.reviewHash,
        _note: 'TripJack v3 returns the cancellation policy inside the Hotel Review response; there is no separate endpoint.',
    });
    writeJson(dir, 'TJ test Hotel cancellation policy Response.json', {
        hid: found.reviewReq.hid,
        optionId: review.data.option.optionId,
        cancellationPolicy: review.data.option.cancellation,
        deadlineDateTime: review.data.option.deadlineDateTime,
    });
    result.hotel = review.data.hotelName;
    step('search / pricing / review', true, review.data.hotelName);

    if (tc.flow === 'REVIEW_ONLY') {
        writeJson(dir, 'UI EVIDENCE - README.md', [
            `# TC 9 - Cancellation policy displayed in our app`,
            '',
            'The cancellation policy from `/hms/v3/hotel/review` (`option.cancellation`) is shown to the customer:',
            '',
            '- Hotel details page, before booking: refundable / non-refundable badge and the cancellation rules per room option.',
            '- Booking details page (My bookings), after booking: "Cancellation policy" section with each time window and its charge.',
            '- Hotel voucher PDF: "Cancellation policy" table with the same windows and charges.',
            '',
            `Values from this run: refundable = ${review.data.option.cancellation?.isRefundable}, ` +
            `windows = ${(review.data.option.cancellation?.penalties || []).length}, hid = ${found.reviewReq.hid}, optionId = ${review.data.option.optionId}`,
            '',
            'Screenshots: UI_evidence_cancellation_policy.png in this folder.',
        ].join('\n'));
        result.outcome = 'OK';
        return result;
    }

    // book or hold (same traveller payload as the app; hold has no payment)
    const bookingId = review.data.bookingId;
    const amount = round2(review.data.option.pricing.totalPrice);
    const payload = {
        bookingId,
        type: 'HOTEL',
        roomTravellerInfo: buildRooms(tc),
        deliveryInfo: { emails: [EMAIL], contacts: [PHONE], code: ['+91'] },
        ...(tc.flow === 'BOOK' && { paymentInfos: [{ amount }] }),
    };
    const isHold = tc.flow.startsWith('HOLD');
    const label = isHold ? 'Hold' : 'Book';
    // v3 has no separate hold API: book without paymentInfos puts the booking on hold
    const placed = await call(() => hotelService.book(payload));
    writeJson(dir, `TJ test Hotel ${label} Request.json`, payload);
    writeJson(dir, `TJ test Hotel ${label} Response.json`, placed.data);
    result.bookingId = bookingId;
    step(label.toLowerCase(), placed.ok, bookingId);
    if (!placed.ok) return result;

    let detail = await pollDetail(bookingId, (s) => SETTLED.includes(s));
    writeJson(dir, 'TJ test hotel booking detail Request.json', { bookingId });
    writeJson(dir, 'TJ test hotel booking detail Response.json', detail?.data);
    let status = bookingStatus(detail?.data);
    step('booking detail', ['SUCCESS', 'ON_HOLD'].includes(status), status);
    ledger.push({ tc: n, bookingId, status });

    if (tc.flow === 'HOLD_CONFIRM' && status === 'ON_HOLD') {
        const confirmReq = { bookingId, paymentInfos: [{ amount }] };
        const confirmed = await call(() => client.post('/oms/v3/hotel/confirm-book', confirmReq, { service: 'hotel' }));
        writeJson(dir, 'TJ test Hotel Confirm Hold Booking Request.json', confirmReq);
        writeJson(dir, 'TJ test Hotel Confirm Hold Booking Response.json', confirmed.data);
        step('confirm hold', confirmed.ok);
        detail = await pollDetail(bookingId, (s) => s && s !== 'ON_HOLD' && SETTLED.includes(s));
        writeJson(dir, 'TJ test hotel booking detail Response.json', detail?.data);
        status = bookingStatus(detail?.data);
        step('booking detail after confirm', status === 'SUCCESS', status);
        ledger[ledger.length - 1].status = status;
    }

    if (tc.cancel && ['SUCCESS', 'ON_HOLD'].includes(status)) {
        await cancelBooking(dir, bookingId, ledger, step);
        status = ledger[ledger.length - 1].status;
    }

    result.outcome = result.steps.every((s) => s.includes(': OK')) ? 'OK' : 'FAILED';
    result.finalStatus = status;
    return result;
};

const cancelBooking = async (dir, bookingId, ledger, step) => {
    const cfg = await tripJackConfigService.getConfig();
    const cancelPath = `oms/v3/hotel/cancel-booking/${encodeURIComponent(bookingId)}`;
    const { baseUrl } = client.resolveBaseUrl(cfg, 'hotel', cancelPath);
    const cancelled = await call(() => hotelService.cancelBooking({ bookingId }));
    if (dir) {
        writeJson(dir, 'TJ Test Hotel Cancel Request.json', `${baseUrl}/${cancelPath}`);
        writeJson(dir, 'TJ Test Hotel Cancel Response.json', cancelled.data);
    }
    step('cancel', cancelled.ok);
    const after = await pollDetail(bookingId, (s) => CANCEL_SETTLED.includes(s), 90000);
    if (dir) writeJson(dir, 'TJ test hotel detail after cancel Response.json', after?.data);
    const status = bookingStatus(after?.data);
    step('booking detail after cancel', CANCEL_SETTLED.includes(status), status);
    const row = ledger.find((r) => r.bookingId === bookingId);
    if (row) row.status = status;
    return { cancelled, status };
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

const writeReadme = (results, cleanup) => {
    const icon = (r) => (r.outcome === 'OK' ? 'PASS' : 'FAIL');
    const lines = [
        '# Travel Forex - TripJack Hotel API Certification (v3) - UAT run',
        '',
        `Generated on **${RUN_DATE}** against the TripJack v3 UAT (apitest) environment.`,
        '',
        '| TC | Scenario | Booking ID | Final status | Result |',
        '|----|----------|------------|--------------|--------|',
        ...results.map((r) => `| ${r.n} | ${r.title} | ${r.bookingId || '-'} | ${r.finalStatus || '-'} | ${icon(r)} |`),
        ...(cleanup ? [`| 14 | Cancel all test bookings and show their Booking Detail | ${cleanup.length} booking(s) | ${[...new Set(cleanup.map((c) => c.statusAfter))].join(', ')} | ${cleanup.every((c) => CANCEL_SETTLED.includes(c.statusAfter)) ? 'PASS' : 'FAIL'} |`] : []),
        '',
        '## Steps per test case',
        '',
        ...results.flatMap((r) => [`**TC ${r.n}** - ${r.hotel || 'no hotel'}`, ...r.steps.map((s) => `- ${s}`), '']),
        '## Test identities (test data only)',
        '',
        `- Individual PAN: \`${PAN}\``,
        `- Corporate PAN: \`${CORPORATE_PAN}\` (TC 13)`,
        `- Passport: \`${PASSPORT.pNum}\`, expiry ${PASSPORT.pDoE}, nationality ${PASSPORT.nationality} (TC 12)`,
        `- Contact: ${EMAIL}, +91 ${PHONE}`,
        '',
        '## Folder structure',
        '',
        'Each `Test Case N/` folder holds the request / response JSON of every call:',
        '',
        '- `TJ test Hotel Search` - `/hms/v3/hotel/listing`',
        '- `TJ test hotelDetail-search` - `/hms/v3/hotel/pricing`',
        '- `TJ test Hotel review` - `/hms/v3/hotel/review`',
        '- `TJ test Hotel Hold` - `/oms/v3/hotel/book` without `paymentInfos` = hold (TC 1, 3, 6)',
        '- `TJ test Hotel Confirm Hold Booking` - `/oms/v3/hotel/confirm-book` (TC 3)',
        '- `TJ test Hotel Book` - `/oms/v3/hotel/book`',
        '- `TJ Test Hotel Cancel` - `/oms/v3/hotel/cancel-booking/{bookingId}`',
        '- `TJ test hotel booking detail` - `/oms/v3/hotel/booking-details` (and `detail after cancel`)',
        '- `TJ test Hotel cancellation policy` - policy block taken from the review response',
        '',
        '## Notes',
        '',
        '- The lead guest of every room is flagged with `isLeadGuest: true`; lead names are unique across rooms.',
        '- Payment amount sent with Book / Confirm-Hold is the review `totalPrice`.',
        '- `timeoutMs: 30000` is sent in every Search and Detail (pricing) request.',
        '- TC 1: the hold is not confirmed; as its auto-cancel deadline is weeks away on UAT, it was cancelled and the Booking Detail after cancel is included.',
        '- TC 14: every test booking of this run is cancelled; its Booking Detail response is in the Test Case 14 folder (CANCELLATION_PENDING is the UAT state while the supplier processes the cancellation).',
        '',
        `Contact: ${EMAIL}`,
    ];
    writeJson(CASES_DIR, 'README.md', lines.join('\n'));
};

(async () => {
    const cfg = await tripJackConfigService.getConfig();
    if (![cfg.hotelBaseUrl, cfg.hotelBookBaseUrl].every((url) => /apitest/i.test(url))) {
        throw new Error(`Refusing to run: TripJack hotel URLs are not the UAT (apitest) ones (environment ${cfg.environment}). This script creates bookings.`);
    }

    const only = (process.argv[2] || '').split(',').map(Number).filter((n) => CASES[n]);
    const numbers = only.length ? only : Object.keys(CASES).map(Number);
    const runCleanup = !only.length || (process.argv[2] || '').split(',').includes('14');
    fs.mkdirSync(CASES_DIR, { recursive: true });

    const ledger = [];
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

    // TC 14: cancel every booking still active, then save each booking's detail (must show cancelled)
    let cleanup = null;
    if (runCleanup) {
        const dir14 = path.join(CASES_DIR, 'Test Case 14');
        const noop = () => {};
        for (const row of ledger.filter((r) => !CANCEL_SETTLED.includes(r.status))) {
            console.log(`  [TC 14] cancelling ${row.bookingId} (TC ${row.tc}, ${row.status})`);
            const { cancelled } = await cancelBooking(null, row.bookingId, ledger, noop);
            row.cancelResponse = cancelled.data;
        }
        // give the supplier time to move CANCELLATION_PENDING -> CANCELLED, then record the detail
        cleanup = [];
        for (let pass = 0; pass < 3; pass += 1) {
            if (pass) await sleep(60000);
            for (const row of ledger) {
                if (cleanup.find((c) => c.bookingId === row.bookingId && c.statusAfter === 'CANCELLED')) continue;
                const detail = await call(() => hotelService.getBookingDetails({ bookingId: row.bookingId }));
                const status = bookingStatus(detail.data);
                row.status = status;
                writeJson(dir14, `TJ test hotel booking detail Request - TC ${row.tc} ${row.bookingId}.json`, { bookingId: row.bookingId });
                writeJson(dir14, `TJ test hotel booking detail Response - TC ${row.tc} ${row.bookingId}.json`, detail.data);
                cleanup = cleanup.filter((c) => c.bookingId !== row.bookingId);
                cleanup.push({ testCase: row.tc, bookingId: row.bookingId, statusAfter: status, ...(row.cancelResponse && { cancelResponse: row.cancelResponse }) });
            }
            if (cleanup.every((c) => c.statusAfter === 'CANCELLED')) break;
        }
        cleanup.sort((a, b) => a.testCase - b.testCase);
        cleanup.forEach((c) => console.log(`  [TC 14] TC ${c.testCase} ${c.bookingId}: ${c.statusAfter}`));
    }

    // keep results of earlier runs (re-running one case updates only that row)
    const resultsFile = path.join(OUT_DIR, 'run-results.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(resultsFile, 'utf8')); } catch { saved = {}; }
    const merged = { ...(saved.results || {}) };
    results.forEach((r) => { merged[r.n] = r; });
    if (saved.cleanup?.length) {
        const fresh = new Set((cleanup || []).map((c) => c.bookingId));
        cleanup = [...saved.cleanup.filter((c) => !fresh.has(c.bookingId) && merged[c.testCase]?.bookingId === c.bookingId), ...(cleanup || [])]
            .sort((a, b) => a.testCase - b.testCase);
    }
    fs.writeFileSync(resultsFile, JSON.stringify({ results: merged, cleanup }, null, 2));
    if (cleanup) {
        writeJson(path.join(CASES_DIR, 'Test Case 14'), 'cleanup_summary.json', {
            bookings: cleanup.map((c) => ({ testCase: c.testCase, bookingId: c.bookingId, status: c.statusAfter })),
            count: cleanup.length,
            details: cleanup,
        });
    }
    writeReadme(Object.values(merged).sort((x, y) => x.n - y.n), cleanup);
    const zipPath = path.join(os.homedir(), 'Downloads', `TravelForex_TripJack_Hotel_Certification_${RUN_DATE}.zip`);
    await zipFolder(CASES_DIR, zipPath);

    console.log('\n================ SUMMARY ================');
    results.forEach((r) => console.log(`TC ${r.n}: ${r.outcome}  ${r.bookingId || ''} ${r.finalStatus || ''}  - ${r.title}`));
    if (cleanup) console.log(`TC 14: cancelled ${cleanup.length} booking(s)`);
    console.log(`\nFolder: ${OUT_DIR}\nZIP:    ${zipPath}`);
    process.exit(results.every((r) => r.outcome === 'OK') ? 0 : 1);
})().catch((error) => {
    console.error('Certification run failed:', error.message);
    process.exit(1);
});
