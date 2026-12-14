export interface CountryOption {
  code: string;
  en: string;
  fa: string;
  aliases: string[];
}

export const WORLD_COUNTRIES: CountryOption[] = [
  { code: 'IR', en: 'Iran', fa: 'ایران', aliases: ['Iran', 'ایران', 'IR'] },
  { code: 'TR', en: 'Turkey', fa: 'ترکیه', aliases: ['Turkey', 'Türkiye', 'ترکیه', 'TR'] },
  { code: 'AE', en: 'United Arab Emirates', fa: 'امارات متحده عربی', aliases: ['United Arab Emirates', 'UAE', 'امارات', 'امارات متحده عربی', 'دبی', 'Dubai', 'AE'] },
  { code: 'DE', en: 'Germany', fa: 'آلمان', aliases: ['Germany', 'آلمان', 'DE'] },
  { code: 'GB', en: 'United Kingdom', fa: 'انگلستان', aliases: ['United Kingdom', 'UK', 'Britain', 'انگلستان', 'بریتانیا', 'GB'] },
  { code: 'US', en: 'United States', fa: 'آمریکا', aliases: ['United States', 'USA', 'US', 'آمریکا', 'ایالات متحده'] },
  { code: 'CA', en: 'Canada', fa: 'کانادا', aliases: ['Canada', 'کانادا', 'CA'] },
  { code: 'FR', en: 'France', fa: 'فرانسه', aliases: ['France', 'فرانسه', 'FR'] },
  { code: 'NL', en: 'Netherlands', fa: 'هلند', aliases: ['Netherlands', 'Holland', 'هلند', 'NL'] },
  { code: 'SE', en: 'Sweden', fa: 'سوئد', aliases: ['Sweden', 'سوئد', 'SE'] },
  { code: 'AU', en: 'Australia', fa: 'استرالیا', aliases: ['Australia', 'استرالیا', 'AU'] },
  { code: 'CH', en: 'Switzerland', fa: 'سوئیس', aliases: ['Switzerland', 'سوئیس', 'CH'] },
  { code: 'AT', en: 'Austria', fa: 'اتریش', aliases: ['Austria', 'اتریش', 'AT'] },
  { code: 'IT', en: 'Italy', fa: 'ایتالیا', aliases: ['Italy', 'ایتالیا', 'IT'] },
  { code: 'ES', en: 'Spain', fa: 'اسپانیا', aliases: ['Spain', 'اسپانیا', 'ES'] },
  { code: 'NO', en: 'Norway', fa: 'نروژ', aliases: ['Norway', 'نروژ', 'NO'] },
  { code: 'DK', en: 'Denmark', fa: 'دانمارک', aliases: ['Denmark', 'دانمارک', 'DK'] },
  { code: 'FI', en: 'Finland', fa: 'فنلاند', aliases: ['Finland', 'فنلاند', 'FI'] },
  { code: 'BE', en: 'Belgium', fa: 'بلژیک', aliases: ['Belgium', 'بلژیک', 'BE'] },
  { code: 'QA', en: 'Qatar', fa: 'قطر', aliases: ['Qatar', 'قطر', 'QA'] },
  { code: 'OM', en: 'Oman', fa: 'عمان', aliases: ['Oman', 'عمان', 'OM'] },
  { code: 'KW', en: 'Kuwait', fa: 'کویت', aliases: ['Kuwait', 'کویت', 'KW'] },
  { code: 'SA', en: 'Saudi Arabia', fa: 'عربستان سعودی', aliases: ['Saudi Arabia', 'عربستان', 'عربستان سعودی', 'SA'] },
  { code: 'IQ', en: 'Iraq', fa: 'عراق', aliases: ['Iraq', 'عراق', 'IQ'] },
  { code: 'AF', en: 'Afghanistan', fa: 'افغانستان', aliases: ['Afghanistan', 'افغانستان', 'AF'] },
  { code: 'TJ', en: 'Tajikistan', fa: 'تاجیکستان', aliases: ['Tajikistan', 'تاجیکستان', 'TJ'] },
  { code: 'AZ', en: 'Azerbaijan', fa: 'آذربایجان', aliases: ['Azerbaijan', 'آذربایجان', 'AZ'] },
  { code: 'AM', en: 'Armenia', fa: 'ارمنستان', aliases: ['Armenia', 'ارمنستان', 'AM'] },
  { code: 'GE', en: 'Georgia', fa: 'گرجستان', aliases: ['Georgia', 'گرجستان', 'GE'] },
  { code: 'RU', en: 'Russia', fa: 'روسیه', aliases: ['Russia', 'روسیه', 'RU'] },
  { code: 'JP', en: 'Japan', fa: 'ژاپن', aliases: ['Japan', 'ژاپن', 'JP'] },
  { code: 'KR', en: 'South Korea', fa: 'کره جنوبی', aliases: ['South Korea', 'Korea', 'کره جنوبی', 'KR'] },
  { code: 'CN', en: 'China', fa: 'چین', aliases: ['China', 'چین', 'CN'] },
  { code: 'IN', en: 'India', fa: 'هند', aliases: ['India', 'هند', 'IN'] },
  { code: 'MY', en: 'Malaysia', fa: 'مالزی', aliases: ['Malaysia', 'مالزی', 'MY'] },
  { code: 'SG', en: 'Singapore', fa: 'سنگاپور', aliases: ['Singapore', 'سنگاپور', 'SG'] },
  { code: 'TH', en: 'Thailand', fa: 'تایلند', aliases: ['Thailand', 'تایلند', 'TH'] },
  { code: 'BR', en: 'Brazil', fa: 'برزیل', aliases: ['Brazil', 'برزیل', 'BR'] },
  { code: 'MX', en: 'Mexico', fa: 'مکزیک', aliases: ['Mexico', 'مکزیک', 'MX'] },
  { code: 'AR', en: 'Argentina', fa: 'آرژانتین', aliases: ['Argentina', 'آرژانتین', 'AR'] },
  { code: 'ZA', en: 'South Africa', fa: 'آفریقای جنوبی', aliases: ['South Africa', 'آفریقای جنوبی', 'ZA'] },
  { code: 'EG', en: 'Egypt', fa: 'مصر', aliases: ['Egypt', 'مصر', 'EG'] },
  { code: 'NZ', en: 'New Zealand', fa: 'نیوزیلند', aliases: ['New Zealand', 'نیوزیلند', 'NZ'] },
];

export function findCountryAliases(input: string): string[] {
  const clean = input.trim().toLowerCase();
  if (!clean) return [];
  const match = WORLD_COUNTRIES.find(
    (c) =>
      c.code.toLowerCase() === clean ||
      c.en.toLowerCase() === clean ||
      c.fa.toLowerCase() === clean ||
      c.aliases.some((a) => a.toLowerCase() === clean)
  );
  return match ? match.aliases : [input.trim()];
}
