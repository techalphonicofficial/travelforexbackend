class AdminProviderController {
    constructor(models = {}, markupService = null) {
        this.ProviderConfig = models.ProviderConfig;
        this.markupService = markupService;
    }

    async index(req, res) {
        try {
            if (!this.ProviderConfig) {
                return res
                    .status(500)
                    .send('Provider config model is not configured');
            }

            const providers = await this.ProviderConfig.findAll({
                order: [['created_at', 'DESC']]
            });

            // Markup settings of the active TripJack configuration
            let markup = null;
            if (this.markupService) {
                try {
                    markup = await this.markupService.getActive();
                } catch (error) {
                    console.error('Markup settings load error:', error.message);
                }
            }

            return res.render('admin/providers/index', {
                title: 'API Providers',
                providers: providers.map((row) =>
                    row.get
                        ? row.get({ plain: true })
                        : row
                ),
                markup,
                success: req.query.success || '',
                error: req.query.error || '',
                user: req.session.user
            });

        } catch (error) {
            console.error(
                'Admin provider index error:',
                error
            );

            return res
                .status(500)
                .send('Internal Server Error');
        }
    }

    async tripjackBookings(req, res) {
        try {
            return res.render('admin/tripjack-bookings/index', {
                title: 'TripJack Bookings',
                adminUser: req.session.user,
                user: req.session.user
            });
        } catch (error) {
            console.error('Admin TripJack bookings error:', error);

            return res.status(500).send('Internal Server Error');
        }
    }

    async create(req, res) {
        try {
            if (!this.ProviderConfig) {
                return res
                    .status(500)
                    .send('Provider config model is not configured');
            }

            const {
                provider_name,
                api_key,
                hotel_url,
                hotel_book_url,
                flight_url,
                environment
            } = req.body;

            if (
                !provider_name ||
                !api_key ||
                !hotel_url ||
                !hotel_book_url ||
                !flight_url ||
                !environment
            ) {
                return res
                    .status(400)
                    .send('All fields are required');
            }

            if (
                !['TEST', 'PRODUCTION'].includes(
                    String(environment).toUpperCase()
                )
            ) {
                return res
                    .status(400)
                    .send('Invalid environment');
            }

            const now = new Date();

            await this.ProviderConfig.create({
                provider_name: provider_name.trim(),
                api_key: api_key.trim(),
                hotel_url: hotel_url.trim(),
                hotel_book_url: hotel_book_url.trim(),
                flight_url: flight_url.trim(),
                environment:
                    String(environment).toUpperCase(),
                created_at: now,
                updated_at: now
            });

            return res.redirect(
                '/admin/providers?success=Provider created successfully'
            );

        } catch (error) {
            console.error(
                'Admin provider create error:',
                error
            );

            return res
                .status(500)
                .send('Internal Server Error');
        }
    }

    async update(req, res) {
        try {
            if (!this.ProviderConfig) {
                return res
                    .status(500)
                    .send('Provider config model is not configured');
            }

            const provider =
                await this.ProviderConfig.findByPk(
                    req.params.id
                );

            if (!provider) {
                return res
                    .status(404)
                    .send('Provider configuration not found');
            }

            const {
                provider_name,
                api_key,
                hotel_url,
                hotel_book_url,
                flight_url,
                environment
            } = req.body;

            if (
                !provider_name ||
                !hotel_url ||
                !hotel_book_url ||
                !flight_url ||
                !environment
            ) {
                return res
                    .status(400)
                    .send('Required fields are missing');
            }

            if (
                !['TEST', 'PRODUCTION'].includes(
                    String(environment).toUpperCase()
                )
            ) {
                return res
                    .status(400)
                    .send('Invalid environment');
            }

            const updateData = {
                provider_name: provider_name.trim(),
                hotel_url: hotel_url.trim(),
                hotel_book_url: hotel_book_url.trim(),
                flight_url: flight_url.trim(),
                environment:
                    String(environment).toUpperCase(),
                updated_at: new Date()
            };

            // Update API key only when a new key is provided
            if (api_key && api_key.trim()) {
                updateData.api_key = api_key.trim();
            }

            await provider.update(updateData);

            return res.redirect(
                '/admin/providers?success=Provider updated successfully'
            );

        } catch (error) {
            console.error(
                'Admin provider update error:',
                error
            );

            return res
                .status(500)
                .send('Internal Server Error');
        }
    }

    // POST /admin/providers/markup  (flight + hotel price markup)
    async saveMarkup(req, res) {
        const back = (key, message) =>
            res.redirect(`/admin/providers?${key}=${encodeURIComponent(message)}`);
        try {
            if (!this.markupService) return back('error', 'Markup service is not configured');

            const active = await this.markupService.getActive();
            if (!active.providerId) {
                return back('error', 'Add the TRIPJACK provider configuration before setting a markup');
            }

            const body = req.body || {};
            const raw = {
                flight: {
                    domestic: {
                        type: body.flight_domestic_type,
                        value: body.flight_domestic_value,
                        infant: body.flight_domestic_infant
                    },
                    international: {
                        type: body.flight_international_type,
                        value: body.flight_international_value,
                        infant: body.flight_international_infant
                    }
                },
                hotel: {
                    type: body.hotel_type,
                    value: body.hotel_value
                },
                gstRate: body.gst_rate
            };

            // reject bad input instead of silently changing it
            const numbers = [
                ['Flight domestic markup', raw.flight.domestic.value, raw.flight.domestic.type],
                ['Flight domestic infant amount', raw.flight.domestic.infant, 'FIXED'],
                ['Flight international markup', raw.flight.international.value, raw.flight.international.type],
                ['Flight international infant amount', raw.flight.international.infant, 'FIXED'],
                ['Hotel markup', raw.hotel.value, raw.hotel.type],
                ['GST rate', raw.gstRate, 'PERCENTAGE']
            ];
            for (const [label, value, type] of numbers) {
                const n = Number(value === '' || value === undefined ? 0 : value);
                if (!Number.isFinite(n) || n < 0) return back('error', `${label} must be 0 or more`);
                if (String(type).toUpperCase() === 'PERCENTAGE' && n > 100) {
                    return back('error', `${label} cannot be more than 100%`);
                }
                if (n > 100000) return back('error', `${label} is too large`);
            }

            const user = req.session?.user || {};
            await this.markupService.saveSettings(
                active.providerId,
                raw,
                user.name || user.email || (user.id ? `User ${user.id}` : null)
            );

            return back('success', 'Markup settings saved. New searches and bookings use them right away.');
        } catch (error) {
            console.error('Admin markup save error:', error);
            return back('error', 'Unable to save markup settings');
        }
    }

    async delete(req, res) {
        try {
            if (!this.ProviderConfig) {
                return res
                    .status(500)
                    .send('Provider config model is not configured');
            }

            const provider =
                await this.ProviderConfig.findByPk(
                    req.params.id
                );

            if (!provider) {
                return res
                    .status(404)
                    .send('Provider configuration not found');
            }

            await provider.destroy();

            return res.redirect(
                '/admin/providers?success=Provider deleted successfully'
            );

        } catch (error) {
            console.error(
                'Admin provider delete error:',
                error
            );

            return res
                .status(500)
                .send('Internal Server Error');
        }
    }
    /* =========================================================
       SUPPLIER (TRIPJACK) BOOKINGS: admin data + actions
       Admin session + "TripJack Bookings" permission protect
       every route under /admin/providers/tripjack-bookings.
    ========================================================= */

    static plain(row) {
        return row && row.get ? row.get({ plain: true }) : row;
    }

    /*
     * A booking the supplier confirmed and the customer then cancels: the
     * markup (with its GST) is kept, only the supplier's refund goes back.
     * Never confirmed, or cancelled by the airline / hotel: full refund.
     */
    static retainedMarkup(booking, cancelledBy = null) {
        const data = booking?.booking_data || {};
        const tj = data.tripjack || data.tripJack || {};
        const refunds = Array.isArray(data.refunds) ? data.refunds : [];
        const bySupplier = cancelledBy === 'SUPPLIER' ||
            refunds.some((r) => r.cancelledBy === 'SUPPLIER' && AdminProviderController.refundCounted(r));
        if (bySupplier) return 0;

        const wasConfirmed = Boolean(data.confirmedAt || tj.bookedAt || refunds.some((r) => r.supplierCancelled));
        const confirmed = booking?.status === 'BOOKED' || (booking?.status === 'CANCELLED' && wasConfirmed);
        return confirmed ? Math.max(0, Number(data.markup?.markupAmount) || 0) : 0;
    }

    /* ICICI "R1000" = accepted: older entries saved it as FAILED */
    static refundCounted(r) {
        return ['SUCCESS', 'PROCESSING', 'MANUAL'].includes(r?.status) ||
            (r?.status === 'FAILED' && !r.checkedAt && r.gatewayResponse?.responseCode === 'R1000');
    }

    static refundTotals(booking, cancelledBy = null) {
        const refunds = Array.isArray(booking?.booking_data?.refunds) ? booking.booking_data.refunds : [];
        const counted = refunds.filter(AdminProviderController.refundCounted);
        const refunded = counted.reduce((sum, r) => sum + Number(r.amount || 0), 0);
        const paid = ['SUCCESS', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(booking?.payment_status)
            ? Number(booking.amount || 0)
            : 0;
        const retained = AdminProviderController.retainedMarkup(booking, cancelledBy);
        return {
            paid,
            refunded: Math.round(refunded * 100) / 100,
            retained: paid ? retained : 0,
            // whole balance (airline / hotel cancelled), and what may go back now
            balance: Math.max(0, Math.round((paid - refunded) * 100) / 100),
            refundable: Math.max(0, Math.round((paid - retained - refunded) * 100) / 100)
        };
    }

    /* Booking fields that follow from its refunds */
    static refundState(booking, refunds) {
        const plain = AdminProviderController.plain(booking);
        const data = { ...(plain.booking_data || {}), refunds };
        const totals = AdminProviderController.refundTotals({ ...plain, booking_data: data });
        const counted = refunds.filter(AdminProviderController.refundCounted);
        const settled = counted.length > 0 && totals.refundable <= 0;

        let status = plain.status;
        if (['BOOKED', 'CANCELLED'].includes(status)) {
            if (settled || counted.some((r) => r.supplierCancelled)) status = 'CANCELLED';
        } else if (settled) {
            status = 'REFUNDED';
        } else if (status === 'REFUNDED') {
            // a refund that turned out to have failed
            status = refunds[refunds.length - 1]?.previousStatus || 'BOOKING_FAILED';
        }

        return {
            totals,
            fields: {
                status,
                payment_status: !counted.length ? 'SUCCESS' : totals.balance <= 0 ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
                booking_data: {
                    ...data,
                    ...(settled && { refundRequired: false }),
                    ...(!settled && status === 'BOOKING_FAILED' && { refundRequired: true })
                }
            }
        };
    }

    /*
     * Accounts that made the bookings (users + customer profile), by user id.
     * withStats adds how many bookings each account has.
     */
    static async loadAccounts(userIds, { withStats = false } = {}) {
        const ids = [...new Set((userIds || []).filter(Boolean).map(String))];
        const accounts = new Map();
        if (!ids.length) return accounts;

        const { Op, fn, col } = require('sequelize');
        const User = require('../models/User');
        const Customer = require('../models/Customer');
        const Booking = require('../models/Booking');

        const [users, profiles, counts] = await Promise.all([
            User.findAll({
                where: { id: { [Op.in]: ids } },
                attributes: ['id', 'name', 'email', 'phone_number', 'type', 'status', 'created_at']
            }),
            Customer.findAll({
                where: { user_id: { [Op.in]: ids } },
                attributes: ['user_id', 'phone', 'city', 'state']
            }).catch(() => []),
            withStats
                ? Booking.findAll({
                    where: { user_id: { [Op.in]: ids } },
                    attributes: ['user_id', 'status', [fn('COUNT', col('id')), 'count']],
                    group: ['user_id', 'status'],
                    raw: true
                })
                : []
        ]);

        const profileOf = new Map(profiles.map((p) => [String(p.user_id), p]));
        users.forEach((user) => {
            const profile = profileOf.get(String(user.id));
            const rows = counts.filter((c) => String(c.user_id) === String(user.id));
            accounts.set(String(user.id), {
                id: user.id,
                name: user.name,
                email: user.email,
                phone: user.phone_number || profile?.phone || null,
                type: user.type,
                active: user.status !== false,
                memberSince: user.created_at,
                city: [profile?.city, profile?.state].filter(Boolean).join(', ') || null,
                ...(withStats && {
                    bookings: rows.reduce((sum, c) => sum + Number(c.count), 0),
                    confirmedBookings: rows.filter((c) => c.status === 'BOOKED').reduce((sum, c) => sum + Number(c.count), 0)
                })
            });
        });
        return accounts;
    }

    // GET /admin/providers/tripjack-bookings/data
    async tripjackBookingsData(req, res) {
        try {
            const { Op, literal, where: sqlWhere } = require('sequelize');
            const Booking = require('../models/Booking');

            const page = Math.max(1, parseInt(req.query.page, 10) || 1);
            const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
            const type = String(req.query.type || 'ALL').toUpperCase();
            const status = String(req.query.status || '').toUpperCase();
            const q = String(req.query.q || '').trim().slice(0, 60);

            const where = {};
            const and = [];
            if (['HOTEL', 'FLIGHT'].includes(type)) where.booking_type = type;
            if (status === 'ACTION') {
                and.push({
                    [Op.or]: [
                        { status: 'BOOKING_FAILED' },
                        sqlWhere(literal(`booking_data->>'refundRequired'`), 'true'),
                        sqlWhere(literal(`booking_data->>'needsManualReview'`), 'true')
                    ]
                });
            } else if (status === 'ACTIVE') {
                // hides unpaid / abandoned attempts
                where.status = { [Op.notIn]: ['INITIATED', 'PAYMENT_NOT_COMPLETED', 'REVIEW_FAILED', 'PAYMENT_INITIATION_FAILED', 'PAYMENT_FAILED'] };
            } else if (status) {
                where.status = status;
            }
            if (q) {
                and.push({
                    [Op.or]: [
                        { booking_reference: { [Op.iLike]: `%${q}%` } },
                        { provider_reference: { [Op.iLike]: `%${q}%` } },
                        { provider_booking_id: { [Op.iLike]: `%${q}%` } },
                        sqlWhere(literal(`booking_data->'contact'->>'email'`), { [Op.iLike]: `%${q}%` }),
                        sqlWhere(literal(`booking_data->'contact'->>'mobile'`), { [Op.iLike]: `%${q}%` }),
                        // account that made the booking (name / email / phone)
                        literal(`"Booking"."user_id"::text IN (SELECT id::text FROM users WHERE name ILIKE ${Booking.sequelize.escape(`%${q}%`)} OR email ILIKE ${Booking.sequelize.escape(`%${q}%`)} OR phone_number ILIKE ${Booking.sequelize.escape(`%${q}%`)})`)
                    ]
                });
            }
            if (and.length) where[Op.and] = and;

            const { count, rows } = await Booking.findAndCountAll({
                where,
                order: [['created_at', 'DESC']],
                limit,
                offset: (page - 1) * limit
            });

            const actionCount = await Booking.count({
                where: {
                    [Op.or]: [
                        { status: 'BOOKING_FAILED' },
                        sqlWhere(literal(`booking_data->>'refundRequired'`), 'true'),
                        sqlWhere(literal(`booking_data->>'needsManualReview'`), 'true')
                    ]
                }
            });

            // Markup earnings on confirmed (BOOKED) bookings for this filter
            let earnings = { bookings: 0, sales: 0, net: 0, profit: 0, gst: 0 };
            try {
                const { fn, col } = require('sequelize');
                // older bookings have no GST split: all of the markup is profit
                const markupOf = `COALESCE((booking_data->'markup'->>'profitAmount')::numeric, (booking_data->'markup'->>'markupAmount')::numeric, 0)`;
                const gstOf = `COALESCE((booking_data->'markup'->>'gstAmount')::numeric, 0)`;
                const [totals] = await Booking.findAll({
                    where: { ...where, [Op.and]: [...and, { status: 'BOOKED' }] },
                    attributes: [
                        [fn('COUNT', col('id')), 'bookings'],
                        [fn('COALESCE', fn('SUM', col('amount')), 0), 'sales'],
                        [fn('COALESCE', fn('SUM', literal(markupOf)), 0), 'profit'],
                        [fn('COALESCE', fn('SUM', literal(gstOf)), 0), 'gst']
                    ],
                    raw: true
                });
                const sales = Number(totals?.sales) || 0;
                const profit = Number(totals?.profit) || 0;
                const gst = Number(totals?.gst) || 0;

                // markup kept on confirmed bookings the customer cancelled
                const counted = ['SUCCESS', 'PROCESSING', 'MANUAL'];
                const json = `COALESCE("Booking"."booking_data"->'refunds', '[]'::jsonb)`;
                const any = (extra) => '(' + counted.map((s) => `${json} @> '[${JSON.stringify({ status: s, ...extra })}]'::jsonb`).join(' OR ') + ')';
                const [kept] = await Booking.findAll({
                    where: {
                        ...where,
                        [Op.and]: [...and,
                            { status: 'CANCELLED', payment_status: { [Op.in]: ['SUCCESS', 'PARTIALLY_REFUNDED'] } },
                            literal(`(booking_data->>'confirmedAt' IS NOT NULL OR booking_data->'tripjack'->>'bookedAt' IS NOT NULL OR ${any({ supplierCancelled: true })})`),
                            literal(`NOT ${any({ cancelledBy: 'SUPPLIER' })}`)
                        ]
                    },
                    attributes: [
                        [fn('COALESCE', fn('SUM', literal(markupOf)), 0), 'profit'],
                        [fn('COALESCE', fn('SUM', literal(gstOf)), 0), 'gst']
                    ],
                    raw: true
                });
                const keptProfit = Math.round((Number(kept?.profit) || 0) * 100) / 100;
                const keptGst = Math.round((Number(kept?.gst) || 0) * 100) / 100;
                earnings = {
                    bookings: Number(totals?.bookings) || 0,
                    sales: Math.round(sales * 100) / 100,
                    net: Math.round((sales - profit - gst) * 100) / 100,
                    gst: Math.round((gst + keptGst) * 100) / 100,
                    profit: Math.round((profit + keptProfit) * 100) / 100,
                    keptProfit
                };
            } catch (error) {
                console.error('Admin bookings earnings error:', error.message);
            }

            const accounts = await AdminProviderController.loadAccounts(rows.map((row) => row.user_id)).catch((error) => {
                console.error('Admin bookings account lookup failed:', error.message);
                return new Map();
            });

            return res.json({
                success: true,
                data: rows.map((row) => {
                    const booking = AdminProviderController.plain(row);
                    const account = accounts.get(String(booking.user_id));
                    return {
                        ...booking,
                        refundSummary: AdminProviderController.refundTotals(booking),
                        account: account ? { id: account.id, name: account.name, email: account.email, phone: account.phone } : null
                    };
                }),
                summary: { actionCount, earnings },
                pagination: {
                    currentPage: page,
                    limit,
                    totalRecords: count,
                    totalPages: Math.ceil(count / limit)
                }
            });
        } catch (error) {
            console.error('Admin supplier bookings list error:', error);
            return res.status(500).json({ success: false, message: 'Unable to load bookings' });
        }
    }

    // GET /admin/providers/tripjack-bookings/:id/details
    async tripjackBookingDetails(req, res) {
        try {
            const Booking = require('../models/Booking');
            const Payment = require('../models/Payment');

            const booking = await Booking.findByPk(req.params.id);
            if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

            const payments = await Payment.findAll({
                where: { booking_id: booking.id },
                order: [['created_at', 'DESC']]
            });

            let customer = null;
            try {
                const accounts = await AdminProviderController.loadAccounts([booking.user_id], { withStats: true });
                customer = accounts.get(String(booking.user_id)) || null;
            } catch (error) {
                console.error('Admin booking account lookup failed:', error.message);
                customer = null;
            }

            const plain = AdminProviderController.plain(booking);

            return res.json({
                success: true,
                data: {
                    booking: plain,
                    refundSummary: AdminProviderController.refundTotals(plain),
                    customer,
                    payments: payments.map((row) => {
                        const p = AdminProviderController.plain(row);
                        if (p.payment_data?.request) delete p.payment_data.request.secureHash;
                        return p;
                    })
                }
            });
        } catch (error) {
            console.error('Admin supplier booking details error:', error);
            return res.status(500).json({ success: false, message: 'Unable to load booking' });
        }
    }

    // POST /admin/providers/tripjack-bookings/:id/refresh
    async tripjackBookingRefresh(req, res) {
        if (req.get('X-Requested-With') !== 'XMLHttpRequest') {
            return res.status(400).json({ success: false, message: 'Invalid request' });
        }
        try {
            const container = require('../container');
            const { iciciPaymentService, bookingService } = container.services;
            const Booking = require('../models/Booking');

            let booking = await Booking.findByPk(req.params.id);
            if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

            if (String(booking.booking_type).toUpperCase() === 'FLIGHT' && booking.status === 'BOOKED') {
                // booked: fetch the latest PNR / e-ticket numbers from the airline
                await iciciPaymentService.syncFlightTickets(booking, { source: 'admin', force: true });
            } else if (String(booking.booking_type).toUpperCase() === 'FLIGHT' && booking.payment_status === 'SUCCESS') {
                await iciciPaymentService.reconcileFlightBooking(booking, { source: 'admin' });
            } else if (String(booking.booking_type).toUpperCase() === 'HOTEL' && iciciPaymentService.reconcileHotelBooking && booking.payment_status === 'SUCCESS') {
                await iciciPaymentService.reconcileHotelBooking(booking);
            } else if (booking.status === 'INITIATED' || booking.status === 'PAYMENT_NOT_COMPLETED') {
                const Payment = require('../models/Payment');
                const payment = await Payment.findOne({ where: { booking_id: booking.id }, order: [['created_at', 'DESC']] });
                if (payment) await iciciPaymentService.checkPaymentStatus(payment);
            }

            booking = await bookingService.findById(req.params.id);
            return res.json({ success: true, data: { status: booking.status, payment_status: booking.payment_status } });
        } catch (error) {
            console.error('Admin supplier booking refresh error:', error);
            return res.status(500).json({ success: false, message: error.message || 'Unable to refresh status' });
        }
    }

    // POST /admin/providers/tripjack-bookings/:id/refunds/:refundId/check  { markFailed? }
    async tripjackRefundCheck(req, res) {
        if (req.get('X-Requested-With') !== 'XMLHttpRequest') {
            return res.status(400).json({ success: false, message: 'Invalid request' });
        }
        AdminProviderController.refundLocks = AdminProviderController.refundLocks || new Set();
        const lockKey = String(req.params.id);
        if (AdminProviderController.refundLocks.has(lockKey)) {
            return res.status(409).json({ success: false, message: 'A refund for this booking is already being processed' });
        }
        AdminProviderController.refundLocks.add(lockKey);
        try {
            const Booking = require('../models/Booking');
            const Payment = require('../models/Payment');
            const { iciciPaymentService } = require('../container').services;

            const booking = await Booking.findByPk(req.params.id);
            const refund = (booking?.booking_data?.refunds || []).find((r) => r.id === req.params.refundId);
            if (!refund) return res.status(404).json({ success: false, message: 'Refund not found' });
            if (refund.method !== 'GATEWAY' || !refund.refundTxnNo || !['PROCESSING', 'FAILED'].includes(refund.status)) {
                return res.status(400).json({ success: false, message: 'This refund has no open status to check' });
            }

            const now = new Date().toISOString();
            let patch;
            if (req.body?.markFailed === true) {
                if (refund.status !== 'PROCESSING') return res.status(400).json({ success: false, message: 'Only a processing refund can be marked failed' });
                const admin = req.session?.user || {};
                patch = { status: 'FAILED', message: 'Marked failed by admin after checking with ICICI', checkedAt: now, resolvedBy: { id: admin.id || null, name: admin.name || null } };
            } else {
                const payment = refund.paymentId
                    ? await Payment.findByPk(refund.paymentId)
                    : await Payment.findOne({ where: { booking_id: booking.id, status: 'success' }, order: [['created_at', 'DESC']] });
                if (!payment) return res.status(400).json({ success: false, message: 'Payment of this refund was not found' });
                const result = await iciciPaymentService.checkRefundStatus({ payment, refundTxnNo: refund.refundTxnNo, amount: refund.amount });
                // an unclear answer does not reopen a refund already known to have failed
                const status = result.status === 'PROCESSING' && refund.status === 'FAILED' && refund.checkedAt ? 'FAILED' : result.status;
                patch = {
                    status,
                    message: result.message || refund.message,
                    ...(status !== 'PROCESSING' && { checkedAt: now }),
                    ...(status === 'SUCCESS' && { completedAt: now }),
                    lastCheck: { at: now, response: result.response }
                };
            }

            await booking.reload();
            const refunds = (booking.booking_data?.refunds || []).map((r) => (r.id === refund.id ? { ...r, ...patch } : r));
            const state = AdminProviderController.refundState(booking, refunds);
            await booking.update(state.fields);

            const text = { SUCCESS: 'Refund completed at ICICI', FAILED: 'Refund failed. It can be issued again.', PROCESSING: 'ICICI has not confirmed this refund yet. Check again later or in the ICICI dashboard.' };
            return res.json({ success: true, message: text[patch.status], data: { status: patch.status, refundSummary: state.totals } });
        } catch (error) {
            console.error('Admin refund status check error:', error.message);
            return res.status(502).json({ success: false, message: error.message || 'Unable to check the refund status' });
        } finally {
            AdminProviderController.refundLocks.delete(lockKey);
        }
    }

    // POST /admin/providers/tripjack-bookings/:id/refund
    async tripjackBookingRefund(req, res) {
        if (req.get('X-Requested-With') !== 'XMLHttpRequest') {
            return res.status(400).json({ success: false, message: 'Invalid request' });
        }

        AdminProviderController.refundLocks = AdminProviderController.refundLocks || new Set();
        const lockKey = String(req.params.id);
        if (AdminProviderController.refundLocks.has(lockKey)) {
            return res.status(409).json({ success: false, message: 'A refund for this booking is already being processed' });
        }
        AdminProviderController.refundLocks.add(lockKey);

        try {
            const Booking = require('../models/Booking');
            const Payment = require('../models/Payment');
            const { iciciPaymentService } = require('../container').services;

            const booking = await Booking.findByPk(req.params.id);
            if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });

            const method = String(req.body?.method || 'GATEWAY').toUpperCase();
            const amount = Math.round(Number(req.body?.amount) * 100) / 100;
            const reason = String(req.body?.reason || '').trim().slice(0, 300);
            const reference = String(req.body?.reference || '').trim().slice(0, 100);
            // only matters for a confirmed booking (see retainedMarkup)
            const cancelledBy = String(req.body?.cancelledBy || '').toUpperCase() === 'SUPPLIER' ? 'SUPPLIER' : 'CUSTOMER';
            const totals = AdminProviderController.refundTotals(AdminProviderController.plain(booking), cancelledBy);

            if (!totals.paid) return res.status(400).json({ success: false, message: 'This booking has no successful payment to refund' });
            if (!['GATEWAY', 'MANUAL'].includes(method)) return res.status(400).json({ success: false, message: 'Invalid refund method' });
            if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ success: false, message: 'Enter a valid refund amount' });
            if (amount > totals.refundable) return res.status(400).json({ success: false, message: `Maximum refundable amount is ₹${totals.refundable}${totals.retained ? ` (markup ₹${totals.retained} is not refunded when the customer cancels)` : ''}` });
            if (reason.length < 5) return res.status(400).json({ success: false, message: 'Enter the refund reason' });
            if (method === 'MANUAL' && !reference) return res.status(400).json({ success: false, message: 'Enter the bank / UTR reference for a manual refund' });
            if (['BOOKED', 'BOOKING_IN_PROGRESS', 'ON_HOLD'].includes(booking.status) && req.body?.supplierCancelled !== true) {
                return res.status(400).json({ success: false, message: 'This booking is confirmed or may still be confirmed. Cancel it with the supplier first and tick the confirmation.' });
            }

            const admin = req.session?.user || {};
            const current = booking.booking_data?.refunds;
            let entry = {
                id: `R${Date.now()}`,
                amount,
                method,
                status: 'MANUAL',
                reason,
                reference: reference || null,
                refundTxnNo: null,
                gatewayRef: method === 'MANUAL' ? reference : null,
                message: method === 'MANUAL' ? 'Recorded manually' : null,
                supplierCancelled: req.body?.supplierCancelled === true,
                cancelledBy,
                previousStatus: booking.status,
                by: { id: admin.id || null, name: admin.name || null, email: admin.email || null },
                createdAt: new Date().toISOString(),
                ...(method === 'MANUAL' && { completedAt: new Date().toISOString() })
            };

            let payment = null;
            let config = null;
            if (method === 'GATEWAY') {
                payment = await Payment.findOne({ where: { booking_id: booking.id, status: 'success' }, order: [['created_at', 'DESC']] });
                if (!payment) return res.status(400).json({ success: false, message: 'Successful gateway payment not found for this booking' });
                config = await iciciPaymentService.refundConfig(payment);
                entry = { ...entry, status: 'PROCESSING', refundTxnNo: iciciPaymentService.newRefundTxnNo(), paymentId: payment.id };
            }

            // saved before ICICI is called: a lost answer can never lead to a second refund
            let refunds = [...(Array.isArray(current) ? current : []), entry];
            let state = AdminProviderController.refundState(booking, refunds);
            if (method === 'MANUAL') {
                await booking.update(state.fields);
            } else {
                await booking.update({ booking_data: { ...(booking.booking_data || {}), refunds } });

                const result = await iciciPaymentService.refundPayment({ payment, amount, refundTxnNo: entry.refundTxnNo, config });
                entry = {
                    ...entry,
                    status: result.status,
                    gatewayRef: result.gatewayRef || null,
                    message: result.message || null,
                    ...(result.status === 'FAILED' && { checkedAt: new Date().toISOString() }),
                    ...(result.status === 'SUCCESS' && { completedAt: new Date().toISOString() }),
                    ...(result.response && { gatewayResponse: result.response })
                };
                await booking.reload();
                refunds = (booking.booking_data?.refunds || []).map((r) => (r.id === entry.id ? entry : r));
                state = AdminProviderController.refundState(booking, refunds);
                await booking.update(state.fields);
            }
            const after = state.totals;

            if (entry.status === 'FAILED') {
                return res.status(502).json({ success: false, message: `Refund was not accepted by the payment gateway${entry.message ? `: ${entry.message}` : ''}`, data: entry });
            }

            return res.json({
                success: true,
                message: entry.status === 'PROCESSING' ? 'Refund submitted to ICICI. Use "Check status" in the refund history for the result.' : 'Refund recorded',
                data: { refund: entry, refundSummary: after }
            });
        } catch (error) {
            console.error('Admin supplier booking refund error:', error);
            return res.status(500).json({ success: false, message: error.message || 'Unable to process refund' });
        } finally {
            AdminProviderController.refundLocks.delete(lockKey);
        }
    }
}

module.exports = AdminProviderController;
