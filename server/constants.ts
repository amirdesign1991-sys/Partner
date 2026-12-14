export interface AgeBracket {
  id: string;
  label: string;
  min: number;
  max: number | null;
}

export const AGE_BRACKETS: AgeBracket[] = [
  { id: '18-22', label: '۱۸ تا ۲۲ سال', min: 18, max: 22 },
  { id: '23-27', label: '۲۳ تا ۲۷ سال', min: 23, max: 27 },
  { id: '28-32', label: '۲۸ تا ۳۲ سال', min: 28, max: 32 },
  { id: '33-37', label: '۳۳ تا ۳۷ سال', min: 33, max: 37 },
  { id: '38-42', label: '۳۸ تا ۴۲ سال', min: 38, max: 42 },
  { id: '43-47', label: '۴۳ تا ۴۷ سال', min: 43, max: 47 },
  { id: '48-52', label: '۴۸ تا ۵۲ سال', min: 48, max: 52 },
  { id: '53-57', label: '۵۳ تا ۵۷ سال', min: 53, max: 57 },
  { id: '58-62', label: '۵۸ تا ۶۲ سال', min: 58, max: 62 },
  { id: '63+', label: '۶۳ سال به بالا', min: 63, max: null },
];

export const VALID_AGE_BRACKET_IDS = new Set(AGE_BRACKETS.map((b) => b.id));

export function getAgeBracketForAge(age: number): string {
  for (const bracket of AGE_BRACKETS) {
    if (bracket.max === null && age >= bracket.min) {
      return bracket.id;
    }
    if (bracket.max !== null && age >= bracket.min && age <= bracket.max) {
      return bracket.id;
    }
  }
  return '18-22';
}

// Telegram-style Stars economy ($0.03 per Star)
export const STAR_PRICE_USD_CENTS = 3;
export const WELCOME_BONUS_STARS = 20; // Equal to 2 searches (one-time only)
export const SEARCH_COST_STARS = 10;
export const PROFILE_VIEW_COST_STARS = 10;
export const LIKE_PROFILE_COST_STARS = 5;
export const SAVE_PROFILE_COST_STARS = 30;
export const CONVERSATION_REQUEST_COST_STARS = 10;
export const START_CHAT_COST_STARS = 10;
export const REFERRAL_BONUS_STARS = 10;

export interface StarPackage {
  id: string;
  stars: number;
  usdCents: number;
}

export const STAR_PACKAGES: StarPackage[] = [
  { id: 'starter-100', stars: 100, usdCents: 300 },
  { id: 'plus-250', stars: 250, usdCents: 750 },
  { id: 'standard-500', stars: 500, usdCents: 1500 },
  { id: 'pro-1000', stars: 1000, usdCents: 3000 },
];
