'use strict';

/*
 * Customer notifications log + email OTP challenges.
 * NotificationService also creates these tables on startup when missing.
 */
const tableExists = async (queryInterface, name) => {
    const tables = await queryInterface.showAllTables();
    return tables.map((t) => (typeof t === 'string' ? t : t.tableName)).includes(name);
};

module.exports = {
    async up(queryInterface, Sequelize) {
        if (!(await tableExists(queryInterface, 'notification_logs'))) {
            await queryInterface.createTable('notification_logs', {
                id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true },
                event: { type: Sequelize.STRING(60), allowNull: false },
                channel: { type: Sequelize.STRING(20), allowNull: false },
                provider: { type: Sequelize.STRING(40), allowNull: true },
                recipient: { type: Sequelize.STRING(200), allowNull: false },
                subject: { type: Sequelize.STRING(255), allowNull: true },
                status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'PENDING' },
                provider_message_id: { type: Sequelize.STRING(120), allowNull: true },
                error_message: { type: Sequelize.TEXT, allowNull: true },
                dedupe_key: { type: Sequelize.STRING(200), allowNull: true, unique: true },
                booking_id: { type: Sequelize.STRING(64), allowNull: true },
                meta: { type: Sequelize.JSONB, allowNull: true },
                sent_at: { type: Sequelize.DATE, allowNull: true },
                created_at: { type: Sequelize.DATE, allowNull: false },
                updated_at: { type: Sequelize.DATE, allowNull: false }
            });
            await queryInterface.addIndex('notification_logs', ['created_at']);
            await queryInterface.addIndex('notification_logs', ['booking_id']);
        }

        if (!(await tableExists(queryInterface, 'auth_otps'))) {
            await queryInterface.createTable('auth_otps', {
                id: { type: Sequelize.UUID, defaultValue: Sequelize.UUIDV4, primaryKey: true },
                purpose: { type: Sequelize.STRING(20), allowNull: false },
                email: { type: Sequelize.STRING(200), allowNull: false },
                code_hash: { type: Sequelize.STRING(128), allowNull: false },
                payload: { type: Sequelize.JSONB, allowNull: true },
                attempts: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
                send_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 1 },
                last_sent_at: { type: Sequelize.DATE, allowNull: true },
                expires_at: { type: Sequelize.DATE, allowNull: false },
                consumed_at: { type: Sequelize.DATE, allowNull: true },
                ip: { type: Sequelize.STRING(64), allowNull: true },
                created_at: { type: Sequelize.DATE, allowNull: false },
                updated_at: { type: Sequelize.DATE, allowNull: false }
            });
            await queryInterface.addIndex('auth_otps', ['email', 'purpose']);
            await queryInterface.addIndex('auth_otps', ['created_at']);
        }
    },

    async down(queryInterface) {
        await queryInterface.dropTable('auth_otps');
        await queryInterface.dropTable('notification_logs');
    }
};
