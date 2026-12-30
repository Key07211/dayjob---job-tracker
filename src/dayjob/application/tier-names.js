// What the three tiers are called on the page. The saved values stay low, ultra and persistent.
export const TIER_NAMES = { low: ['休闲', 'Casual'], ultra: ['商务', 'Business'], persistent: ['运动', 'Sport'] };
export const tierName = (t, key) => t(...(TIER_NAMES[key] || TIER_NAMES.low));
