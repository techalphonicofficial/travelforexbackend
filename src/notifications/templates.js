/**
 * Customer notification content.
 *
 * Every event returns { email: { subject, html, text } }. SMS / WhatsApp
 * text can be added per event later ({ sms: { text }, whatsapp: {...} }).
 * Customer content never names the supplier and only shows the amount the
 * customer paid.
 */

const esc = (value) => String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const money = (amount, currency = 'INR') => {
    const n = Number(amount);
    if (!Number.isFinite(n)) return '';
    const value = n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    return currency === 'INR' ? `Rs. ${value}` : `${currency} ${value}`;
};

const formatDate = (value, withTime = false) => {
    if (!value) return '';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        ...(withTime && { hour: '2-digit', minute: '2-digit', hour12: true })
    });
};

/* supplier ids (TJS..., TJP...) are never a PNR */
const SUPPLIER_ID = /^TJ[A-Z]?\d{6,}$/i;

/* ---------------- booking -> customer facts ---------------- */

const flightJourneys = (data) => {
    const supplier = data.tripJack || data.tripjack || {};
    const trips = supplier.bookingDetails?.itemInfos?.AIR?.tripInfos || data.review?.tripInfos || [];
    return (Array.isArray(trips) ? trips : []).map((trip) => {
        const segments = Array.isArray(trip?.sI) ? trip.sI : [];
        if (!segments.length) return null;
        const first = segments[0];
        const last = segments[segments.length - 1];
        return {
            from: first.da?.city || first.da?.code || '',
            fromCode: first.da?.code || '',
            to: last.aa?.city || last.aa?.code || '',
            toCode: last.aa?.code || '',
            departure: first.dt,
            arrival: last.at,
            stops: segments.length - 1,
            flights: segments.map((s) => `${s.fD?.aI?.name || ''} ${s.fD?.aI?.code || ''}-${s.fD?.fN || ''}`.trim()).join(', ')
        };
    }).filter(Boolean);
};

const airlinePnr = (booking, data) => {
    if (data.pnr && !SUPPLIER_ID.test(String(data.pnr))) return String(data.pnr);
    const ref = String(booking.provider_reference || '').trim();
    if (!ref || SUPPLIER_ID.test(ref) || ref === String(booking.provider_booking_id || '')) return '';
    return ref;
};

const hotelFacts = (data) => {
    const supplier = data.tripjack || data.tripJack || {};
    const review = supplier.review || {};
    const summary = supplier.summary || {};
    const hotel = data.hotel || {};
    const option = review.option || {};
    const rooms = Array.isArray(data.search?.rooms) ? data.search.rooms : [];
    const checkIn = data.search?.checkIn || summary.stay?.checkIn || '';
    const checkOut = data.search?.checkOut || summary.stay?.checkOut || '';
    const nights = checkIn && checkOut
        ? Math.max(1, Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86400000))
        : null;
    return {
        name: hotel.hotelName || hotel.name || review.hotelName || summary.hotel?.name || 'Your hotel',
        address: hotel.address || summary.hotel?.address || '',
        checkIn,
        checkOut,
        nights,
        rooms: rooms.length || (Array.isArray(option.roomInfo) ? option.roomInfo.length : 1),
        guests: rooms.reduce((sum, r) => sum + Number(r.adults || 0) + Number(r.children || 0), 0) || null,
        room: option.roomInfo?.[0]?.name || '',
        meal: option.mealBasis || '',
        confirmation: supplier.hotelConfirmationNumber || summary.hotelConfirmationNumber || ''
    };
};

/* Everything a booking email needs, from a Booking row */
const bookingFacts = (booking, brand) => {
    const row = booking && booking.get ? booking.get({ plain: true }) : booking;
    const data = row.booking_data || {};
    const isFlight = String(row.booking_type).toUpperCase() === 'FLIGHT';
    const contact = data.contact || data.primaryGuest || {};
    const passengers = Array.isArray(data.passengers) ? data.passengers : [];
    const lead = passengers[0] || data.primaryGuest || {};
    return {
        id: row.id,
        reference: row.booking_reference,
        isFlight,
        typeLabel: isFlight ? 'Flight' : 'Hotel',
        amount: row.amount,
        currency: row.currency || 'INR',
        customerName: [lead.firstName, lead.lastName].filter(Boolean).join(' ') || contact.name || '',
        email: String(contact.email || '').replace(/^mailto:/, '').trim(),
        phone: contact.mobile || '',
        journeys: isFlight ? flightJourneys(data) : [],
        travellers: isFlight
            ? passengers.map((p) => [p.title, p.firstName, p.lastName].filter(Boolean).join(' ')).filter(Boolean)
            : [],
        pnr: isFlight ? airlinePnr(row, data) : '',
        pnrDetails: isFlight && data.pnrDetails && typeof data.pnrDetails === 'object' ? data.pnrDetails : null,
        hotel: isFlight ? null : hotelFacts(data),
        link: `${brand.siteUrl}/profile/${encodeURIComponent(row.booking_reference || '')}`
    };
};

/* ---------------- layout ---------------- */

const button = (href, label) => `
  <table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 8px;">
    <tr><td style="border-radius:8px;background:#0f4c81;">
      <a href="${esc(href)}" style="display:inline-block;padding:12px 26px;font-weight:700;color:#ffffff;text-decoration:none;font-size:15px;">${esc(label)}</a>
    </td></tr>
  </table>`;

const rows = (pairs) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:16px 0;font-size:14px;">
    ${pairs.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `
      <tr>
        <td style="padding:9px 12px;border-bottom:1px solid #eef0f3;color:#6b7280;width:42%;vertical-align:top;">${esc(k)}</td>
        <td style="padding:9px 12px;border-bottom:1px solid #eef0f3;color:#111827;font-weight:600;">${esc(v)}</td>
      </tr>`).join('')}
  </table>`;

const layout = (brand, { title, preheader, body }) => {
    const header = brand.logoUrl
        ? `<img src="${esc(brand.logoUrl)}" alt="${esc(brand.name)}" style="max-height:44px;max-width:200px;border:0;">`
        : `<span style="font-size:22px;font-weight:800;color:#0f4c81;">${esc(brand.name)}</span>`;
    const support = [
        brand.supportEmail && `<a href="mailto:${esc(brand.supportEmail)}" style="color:#0f4c81;">${esc(brand.supportEmail)}</a>`,
        brand.supportPhone && esc(brand.supportPhone)
    ].filter(Boolean).join(' &middot; ');

    return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#f3f5f8;font-family:Arial,Helvetica,sans-serif;color:#111827;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader || '')}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f8;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;">
        <tr><td style="padding:22px 28px;border-bottom:1px solid #eef0f3;">${header}</td></tr>
        <tr><td style="padding:28px;font-size:15px;line-height:1.6;">
          <h1 style="margin:0 0 12px;font-size:21px;color:#111827;">${esc(title)}</h1>
          ${body}
        </td></tr>
        <tr><td style="padding:18px 28px;background:#f9fafb;font-size:12px;color:#6b7280;line-height:1.6;">
          ${support ? `Need help? ${support}<br>` : ''}
          This is an automated message from ${esc(brand.name)}. Please do not share OTPs or payment details with anyone.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
};

const greeting = (name) => `<p style="margin:0 0 12px;">Hi ${esc(name || 'there')},</p>`;

/* ---------------- booking blocks ---------------- */

const itineraryHtml = (f) => {
    if (f.isFlight) {
        const journeys = f.journeys.map((j) => `
          <tr><td style="padding:12px;border:1px solid #eef0f3;border-radius:8px;">
            <div style="font-weight:700;font-size:15px;">${esc(j.from)} (${esc(j.fromCode)}) &rarr; ${esc(j.to)} (${esc(j.toCode)})</div>
            <div style="color:#6b7280;font-size:13px;margin-top:4px;">
              ${esc(formatDate(j.departure, true))} &middot; ${j.stops ? `${j.stops} stop${j.stops > 1 ? 's' : ''}` : 'Non-stop'}<br>${esc(j.flights)}
            </div>
            ${f.pnrDetails && f.pnrDetails[`${j.fromCode}-${j.toCode}`] ? `<div style="margin-top:6px;font-weight:700;">PNR: ${esc(f.pnrDetails[`${j.fromCode}-${j.toCode}`])}</div>` : ''}
          </td></tr>
          <tr><td style="height:8px;"></td></tr>`).join('');
        return journeys
            ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:12px 0;">${journeys}</table>`
            : '';
    }
    const h = f.hotel || {};
    return rows([
        ['Hotel', h.name],
        ['Address', h.address],
        ['Check-in', formatDate(h.checkIn)],
        ['Check-out', formatDate(h.checkOut)],
        ['Stay', h.nights ? `${h.nights} night${h.nights > 1 ? 's' : ''}, ${h.rooms} room${h.rooms > 1 ? 's' : ''}` : ''],
        ['Room', h.room],
        ['Meal plan', h.meal]
    ]);
};

const bookingRows = (f, extra = []) => rows([
    ['Booking reference', f.reference],
    ['Booking type', f.typeLabel],
    ...extra,
    ...(f.isFlight && f.travellers.length ? [['Travellers', f.travellers.join(', ')]] : [])
]);

const journeyText = (f) => f.isFlight
    ? f.journeys.map((j) => `${j.fromCode}-${j.toCode} ${formatDate(j.departure, true)} (${j.flights})`).join('\n')
    : `${f.hotel?.name || ''}, ${formatDate(f.hotel?.checkIn)} to ${formatDate(f.hotel?.checkOut)}`;

const shortTrip = (f) => f.isFlight
    ? f.journeys.map((j) => `${j.fromCode}-${j.toCode}`).join(', ')
    : (f.hotel?.name || 'Hotel');

/* ---------------- events ---------------- */

const OTP_PURPOSE = {
    SIGNUP: { title: 'Verify your email', line: 'Use this code to finish creating your account.' },
    LOGIN: { title: 'Your login code', line: 'Use this code to finish signing in.' },
    RESET: { title: 'Reset your password', line: 'Use this code to reset your password.' }
};

const TEMPLATES = {
    AUTH_OTP: (brand, { name, code, purpose, minutes }) => {
        const p = OTP_PURPOSE[purpose] || OTP_PURPOSE.LOGIN;
        const subject = `${code} is your ${brand.name} ${purpose === 'RESET' ? 'password reset' : purpose === 'SIGNUP' ? 'verification' : 'login'} code`;
        const html = layout(brand, {
            title: p.title,
            preheader: `${code} – valid for ${minutes} minutes`,
            body: `${greeting(name)}
              <p style="margin:0 0 12px;">${esc(p.line)}</p>
              <div style="margin:20px 0;padding:18px;text-align:center;background:#f3f6fb;border-radius:10px;font-size:32px;letter-spacing:8px;font-weight:800;color:#0f4c81;">${esc(code)}</div>
              <p style="margin:0 0 8px;color:#6b7280;font-size:13px;">The code is valid for ${esc(minutes)} minutes. If you did not request it, you can ignore this email; your account stays safe.</p>`
        });
        const text = `${p.title}\n\n${p.line}\n\nCode: ${code}\nValid for ${minutes} minutes. If you did not request it, ignore this email.\n\n${brand.name}`;
        return { email: { subject, html, text, sensitive: true, important: true } };
    },

    BOOKING_CREATED: (brand, { booking }) => {
        const f = bookingFacts(booking, brand);
        return {
            email: {
                subject: `Booking received - ${f.reference} (${shortTrip(f)})`,
                html: layout(brand, {
                    title: 'We have received your booking',
                    preheader: `Complete the payment to confirm booking ${f.reference}`,
                    body: `${greeting(f.customerName)}
                      <p style="margin:0;">Thank you for choosing ${esc(brand.name)}. Your ${esc(f.typeLabel.toLowerCase())} booking is reserved. It will be confirmed once the payment is complete.</p>
                      ${bookingRows(f, [['Amount payable', money(f.amount, f.currency)], ['Status', 'Awaiting payment']])}
                      ${itineraryHtml(f)}
                      ${button(f.link, 'View booking')}`
                }),
                text: `We have received your booking ${f.reference}.\n${journeyText(f)}\nAmount payable: ${money(f.amount, f.currency)}\nIt will be confirmed once the payment is complete.\n${f.link}`
            }
        };
    },

    PAYMENT_SUCCESS: (brand, { booking }) => {
        const f = bookingFacts(booking, brand);
        return {
            email: {
                subject: `Payment received - ${f.reference}`,
                html: layout(brand, {
                    title: 'Payment successful',
                    preheader: `We received ${money(f.amount, f.currency)} for booking ${f.reference}`,
                    body: `${greeting(f.customerName)}
                      <p style="margin:0;">We have received your payment of <b>${esc(money(f.amount, f.currency))}</b>. We are now confirming your ${esc(f.typeLabel.toLowerCase())} booking and will email you as soon as it is confirmed.</p>
                      ${bookingRows(f, [['Amount paid', money(f.amount, f.currency)], ['Status', 'Confirming booking']])}
                      ${itineraryHtml(f)}
                      ${button(f.link, 'Track booking')}`
                }),
                text: `Payment of ${money(f.amount, f.currency)} received for booking ${f.reference}. We are confirming your booking and will email you once it is confirmed.\n${f.link}`
            }
        };
    },

    PAYMENT_FAILED: (brand, { booking }) => {
        const f = bookingFacts(booking, brand);
        return {
            email: {
                subject: `Payment not completed - ${f.reference}`,
                html: layout(brand, {
                    title: 'Your payment did not go through',
                    preheader: `Booking ${f.reference} is not confirmed yet`,
                    body: `${greeting(f.customerName)}
                      <p style="margin:0;">The payment for your ${esc(f.typeLabel.toLowerCase())} booking could not be completed, so the booking is not confirmed. If any amount was deducted from your account, it will be returned by your bank automatically.</p>
                      ${bookingRows(f, [['Amount', money(f.amount, f.currency)], ['Status', 'Payment failed']])}
                      <p style="margin:0;">You can search again and book with another payment method.</p>
                      ${button(brand.siteUrl, `Book again`)}`
                }),
                text: `The payment for booking ${f.reference} could not be completed, so the booking is not confirmed. Any amount deducted will be returned by your bank.\n${brand.siteUrl}`
            }
        };
    },

    BOOKING_CONFIRMED: (brand, { booking }) => {
        const f = bookingFacts(booking, brand);
        const extra = f.isFlight
            ? [['Airline PNR', f.pnr || 'Will be emailed shortly'], ['Amount paid', money(f.amount, f.currency)]]
            : [['Hotel confirmation no.', f.hotel?.confirmation || 'Will be shared by the hotel'], ['Amount paid', money(f.amount, f.currency)]];
        return {
            email: {
                subject: `Booking confirmed - ${f.reference}${f.pnr ? ` | PNR ${f.pnr}` : ''}`,
                html: layout(brand, {
                    title: `Your ${f.typeLabel.toLowerCase()} booking is confirmed`,
                    preheader: `${shortTrip(f)} – booking ${f.reference} is confirmed`,
                    body: `${greeting(f.customerName)}
                      <p style="margin:0;">Great news! Your booking is confirmed.${f.isFlight ? ' Please carry a valid photo ID and reach the airport on time.' : ' Please carry a valid photo ID at check-in.'}</p>
                      ${bookingRows(f, extra)}
                      ${itineraryHtml(f)}
                      ${button(f.link, f.isFlight ? 'View e-ticket' : 'View voucher')}`
                }),
                text: `Booking ${f.reference} is confirmed.${f.pnr ? ` PNR: ${f.pnr}.` : ''}\n${journeyText(f)}\nAmount paid: ${money(f.amount, f.currency)}\n${f.link}`
            }
        };
    },

    PNR_GENERATED: (brand, { booking }) => {
        const f = bookingFacts(booking, brand);
        return {
            email: {
                subject: `Your PNR ${f.pnr} - ${f.reference}`,
                html: layout(brand, {
                    title: 'Your flight PNR is ready',
                    preheader: `PNR ${f.pnr} for ${shortTrip(f)}`,
                    body: `${greeting(f.customerName)}
                      <p style="margin:0;">Your airline PNR has been issued. Use it for web check-in and at the airport.</p>
                      ${bookingRows(f, [['Airline PNR', f.pnr]])}
                      ${itineraryHtml(f)}
                      ${button(f.link, 'Download e-ticket')}`
                }),
                text: `Your airline PNR for booking ${f.reference} is ${f.pnr}.\n${journeyText(f)}\n${f.link}`
            }
        };
    },

    BOOKING_FAILED: (brand, { booking }) => {
        const f = bookingFacts(booking, brand);
        return {
            email: {
                subject: `Booking could not be confirmed - ${f.reference}`,
                html: layout(brand, {
                    title: 'We could not confirm your booking',
                    preheader: `Your payment for ${f.reference} will be refunded`,
                    body: `${greeting(f.customerName)}
                      <p style="margin:0;">We are sorry. We received your payment, but the ${esc(f.isFlight ? 'airline' : 'hotel')} could not confirm this booking. The full amount of <b>${esc(money(f.amount, f.currency))}</b> will be refunded to your original payment method. Our team will contact you shortly.</p>
                      ${bookingRows(f, [['Amount to be refunded', money(f.amount, f.currency)], ['Status', 'Refund in progress']])}
                      ${button(f.link, 'View booking')}`
                }),
                text: `We could not confirm booking ${f.reference}. The full amount of ${money(f.amount, f.currency)} will be refunded to your original payment method.\n${f.link}`
            }
        };
    }
};

/* Sample content for the admin test email */
const testEmail = (brand) => ({
    subject: `Test email from ${brand.name}`,
    html: layout(brand, {
        title: 'Email settings are working',
        preheader: 'Your notification email settings are set up correctly',
        body: `<p style="margin:0;">This test email confirms that ${esc(brand.name)} can send OTP and booking emails to customers.</p>`
    }),
    text: `This test email confirms that ${brand.name} can send OTP and booking emails to customers.`
});

module.exports = {
    TEMPLATES,
    bookingFacts,
    testEmail
};
