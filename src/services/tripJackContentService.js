const { Op, col, fn, literal } = require('sequelize');

const titleCaseWords = (value) => String(value || '')
    .toLowerCase()
    .replace(/\b([a-z])/g, (char) => char.toUpperCase());

class TripJackContentService {
    constructor(tripJackClient, tripJackCityRegionModel) {
        this.tripJackClient = tripJackClient;
        this.tripJackCityRegionModel = tripJackCityRegionModel;
    }

    /**
     * Search the locally cached city/region list by name (all countries).
     * Does NOT call TripJack — reads from our own DB.
     *
     * Ranking: exact name, then name starting with the text, then a word
     * starting with it, then anywhere; places outside India one and a half
     * steps lower. Within a score: cities before areas/states, shorter names
     * first. Each row gets matchRank (the score) so the search box can mix
     * cities and hotels.
     *
     * @param {string} query
     * @param {number} [limit=10]
     * @param {string} [countryName] optional country filter
     * @returns {Promise<Array>}
     */
    async searchCities(query, limit = 10, countryName) {
        if (!query || typeof query !== 'string' || !query.trim()) {
            throw new Error('Search query is required');
        }

        const text = query.trim().slice(0, 80);
        const like = text.replace(/[%_\\]/g, (char) => `\\${char}`);
        const escape = (value) => this.tripJackCityRegionModel.sequelize.escape(value);
        // Same order as the supplier's search box ("delhi" -> Delhi and vicinity,
        // New Delhi, National Capital Territory of Delhi, then areas of Delhi):
        //   India:   name exact 0, starts with 1, a word starts with 2,
        //            contains 3, only the parent place matches (an area) 3.5
        //   abroad:  the same + 5, so foreign places come after every Indian one,
        //            except the exact name of a big destination (vicinity / state): 0.5
        // Country is stored in mixed case ("INDIA" / "India"), so compare upper case.
        const rankSql = `(CASE
            WHEN "cityName" ILIKE ${escape(like)} THEN 0
            WHEN "cityName" ILIKE ${escape(`${like}%`)} THEN 1
            WHEN "cityName" ILIKE ${escape(`% ${like}%`)} THEN 2
            WHEN "cityName" ILIKE ${escape(`%${like}%`)} THEN 3
            ELSE 3.5 END
            + CASE
                WHEN UPPER("countryName") = 'INDIA' THEN 0
                -- big foreign destination ("Bali", "Paris and vicinity"): right after an exact Indian name
                WHEN "cityName" ILIKE ${escape(like)} AND "regionType" IN ('MULTI_CITY_VICINITY', 'PROVINCE_STATE') THEN 0.5
                ELSE 5 END)`;
        // area of a matching place: "VASANT VIHAR, NEW DELHI, ..." for "delhi"
        const parentLike = [escape(`%, ${like}%`), escape(`% ${like}%,%`)];

        const rows = await this.tripJackCityRegionModel.findAll({
            where: {
                [Op.or]: [
                    { cityName: { [Op.iLike]: `%${like}%` } },
                    literal(`("fullRegionName" ILIKE ${parentLike[0]} OR "fullRegionName" ILIKE ${parentLike[1]})`)
                ],
                ...(countryName && { [Op.and]: [literal(`UPPER("countryName") = ${escape(String(countryName).toUpperCase())}`)] })
            },
            attributes: {
                include: [[literal(rankSql), 'matchRank']]
            },
            order: [
                [literal(rankSql), 'ASC'],
                [literal(`CASE "regionType" WHEN 'MULTI_CITY_VICINITY' THEN 0 WHEN 'CITY' THEN 1 WHEN 'PROVINCE_STATE' THEN 2 ELSE 3 END`), 'ASC'],
                // supplier-curated entries are stored in mixed case ("London", "Delhi")
                [literal(`CASE WHEN "cityName" <> UPPER("cityName") THEN 0 ELSE 1 END`), 'ASC'],
                // plot / block / pocket style sub-areas last
                [literal(`CASE WHEN "cityName" ~* '^(block|pocket|sector|plot|phase|gali|street|lane|road)\\M|\\m(block|pocket)$' OR "cityName" ~ '[0-9]' THEN 1 ELSE 0 END`), 'ASC'],
                [literal('LENGTH("fullRegionName")'), 'ASC'],
                ['cityName', 'ASC']
            ],
            limit: 40
        });

        // one row per place (the same place can come in upper and mixed case)
        const seen = new Set();
        const places = rows
            .map((row) => {
                const plain = row.get ? row.get({ plain: true }) : row;
                const vicinity = String(plain.regionType).toUpperCase() === 'MULTI_CITY_VICINITY';
                return {
                    ...plain,
                    matchRank: Number(plain.matchRank),
                    // label as the supplier shows it: "Delhi AND VICINITY"
                    displayName: vicinity ? `${plain.cityName} AND VICINITY` : plain.cityName
                };
            })
            .filter((item) => {
                const key = `${String(item.fullRegionName).toUpperCase()}|${item.regionType}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            })
            .slice(0, Math.min(Math.max(Number(limit) || 10, 1), 20));

        // a whole country ("maldives", "thailand"): first, when no place has that exact name
        const countries = countryName ? [] : await this.matchingCountries(text).catch(() => []);
        const countryRows = countries
            .filter((country) => !places.some((place) =>
                String(place.countryName).toUpperCase() === country &&
                String(place.cityName).toUpperCase() === country))
            .map((country) => {
                const name = titleCaseWords(country);
                return {
                    cityRegionId: null,
                    cityName: name,
                    displayName: name,
                    regionName: name,
                    countryName: country,
                    regionType: 'COUNTRY',
                    fullRegionName: `All hotels in ${name}`,
                    matchRank: 0.4
                };
            });

        return [...countryRows, ...places].slice(0, Math.min(Math.max(Number(limit) || 10, 1), 20));
    }

    /*
     * Countries whose name is or starts with the text (upper case).
     * India is left out: a whole-India hotel list is not useful.
     * The country list is read once a day.
     */
    async matchingCountries(text) {
        const query = String(text || '').trim().toUpperCase();
        if (query.length < 3) return [];
        if (!this.countryCache || Date.now() - this.countryCache.at > 24 * 60 * 60 * 1000) {
            const rows = await this.tripJackCityRegionModel.findAll({
                attributes: [[fn('DISTINCT', fn('UPPER', col('countryName'))), 'name']],
                raw: true
            });
            this.countryCache = {
                at: Date.now(),
                list: rows.map((row) => String(row.name || '').trim()).filter(Boolean)
            };
        }
        return this.countryCache.list
            .filter((name) => name !== 'INDIA' && (name === query || (query.length >= 4 && name.startsWith(query))))
            .sort((a, b) => (a === query ? -1 : b === query ? 1 : a.length - b.length))
            .slice(0, 2);
    }

    /**
     * Get TripJack hotel IDs (hids) for one or more region IDs.
     *
     * @param {Object} params
     * @param {string[]} [params.regionIds]
     * @param {string} [params.countryName]
     * @param {number} [params.page=0]
     * @param {number} [params.size=2000]
     * @returns {Promise<Object>}
     */
    async hotelIdsByRegion({ regionIds, countryName, page = 0, size = 2000 }) {
        if (!regionIds?.length && !countryName) {
            throw new Error('Either regionIds or countryName is required');
        }

        const payload = { page, size };

        if (regionIds?.length) payload.regionIds = regionIds;
        if (countryName) payload.countryName = countryName;

        return this.tripJackClient.post(
            '/hms/v3/content/fetch-hotel-mapping',
            payload
        );
    }
}

module.exports = TripJackContentService;