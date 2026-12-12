export const FREE_TIER_CREDITS = 20;
export const PACK_CREDITS = 100;
export const PACK_PRICE_SAR = 29;
export const PACK_ID = 'extra-100';

export const FEATURE_COSTS = Object.freeze({
  parse_resume: 0,
  ai_match: 2,
  vision2030: 2,
  optimize: 5,
  interview_prep: 3,
  cover_letter: 4,
  export_template: 0,
});

/** @param {string | undefined} flag @param {string | undefined} environment */
export function isPurchaseEnabled(flag, environment = 'sandbox') {
  return flag === 'true' && (environment === 'sandbox' || environment === 'live');
}

/** @param {string} language */
export function checkoutUrl(language) {
  return `/checkout?pack=${PACK_ID}&lang=${language.startsWith('ar') ? 'ar' : 'en'}`;
}

/**
 * @param {number} amount
 * @param {string} language
 */
export function formatCredits(amount, language) {
  return amount.toLocaleString(language === 'ar' ? 'ar-SA-u-nu-arab' : 'en');
}

/** @param {string} language */
export function offerValues(language) {
  const arabic = language.startsWith('ar');
  const format = new Intl.NumberFormat(arabic ? 'ar-SA-u-nu-arab' : 'en').format;
  const basic = FEATURE_COSTS.ai_match + FEATURE_COSTS.optimize;
  const extended = basic + FEATURE_COSTS.cover_letter + FEATURE_COSTS.interview_prep;
  const jobs = (balance, cost) => {
    const count = Math.floor(balance / cost);
    if (!arabic) return format(count);
    if (count === 1) return 'وظيفة واحدة';
    if (count === 2) return 'وظيفتين';
    return format(count) + (count % 100 >= 3 && count % 100 <= 10 ? ' وظائف' : ' وظيفة');
  };
  return {
    unmetered: format(0),
    price: format(PACK_PRICE_SAR), free: format(FREE_TIER_CREDITS), pack: format(PACK_CREDITS),
    basic: format(basic), extended: format(extended), all: format(extended + FEATURE_COSTS.vision2030),
    freeJobs: jobs(FREE_TIER_CREDITS, basic), extraJobs: jobs(PACK_CREDITS, basic),
    freeExtended: jobs(FREE_TIER_CREDITS, extended), paidExtended: jobs(PACK_CREDITS, extended),
    ...Object.fromEntries(Object.entries(FEATURE_COSTS).map(([key, value]) => [key, format(value)])),
  };
}
