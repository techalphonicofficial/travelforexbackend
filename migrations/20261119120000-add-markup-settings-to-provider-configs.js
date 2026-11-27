'use strict';

/*
 * Flight / hotel price markup settings (admin API settings page).
 * MarkupService also adds this column on startup (ADD COLUMN IF NOT EXISTS).
 */
module.exports = {
    async up(queryInterface) {
        await queryInterface.sequelize.query(
            'ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS markup_settings JSONB'
        );
    },

    async down(queryInterface) {
        await queryInterface.sequelize.query(
            'ALTER TABLE provider_configs DROP COLUMN IF EXISTS markup_settings'
        );
    }
};
