// Tabi subscription catalog — pricing and confirmed quotas only.
// null means "not approved yet": never enforce a guessed limit.
export const PLAN_CATALOG = Object.freeze({
  free: Object.freeze({ id:"free", name:"Free", priceEUR:0, billing:"free", description:"Бесплатный базовый доступ к Tabi.", dailyMessages:27, superSaturdayMessages:163, seatsIncluded:1 }),
  basic: Object.freeze({ id:"basic", name:"Basic", priceEUR:5, billing:"monthly", description:"Базовый доступ к Tabi. Ограниченные функции и лимиты.", dailyMessages:null, superSaturdayMessages:221, seatsIncluded:1 }),
  plus: Object.freeze({ id:"plus", name:"Plus", priceEUR:21, billing:"monthly", description:"Больше возможностей и увеличенные лимиты.", dailyMessages:null, superSaturdayMessages:null, seatsIncluded:1 }),
  pro: Object.freeze({ id:"pro", name:"Pro", priceEUR:50, billing:"monthly", description:"Расширенные функции и высокие лимиты.", dailyMessages:567, weeklyMessages:3969, superSaturdayMessages:678, seatsIncluded:1 }),
  max: Object.freeze({ id:"max", name:"Max", priceEUR:100, billing:"monthly", description:"Максимальные возможности для индивидуального пользователя.", dailyMessages:1111, weeklyMessages:7777, superSaturdayMessages:10000, seatsIncluded:1 }),
  business: Object.freeze({ id:"business", name:"Business", priceEUR:500, billing:"monthly", description:"Тариф для компаний, команд и организаций.", dailyMessages:null, superSaturdayMessages:null, seatsIncluded:10 }),
});

export function getPlan(planId) {
  return PLAN_CATALOG[String(planId || "free").toLowerCase()] || PLAN_CATALOG.free;
}

// Super Saturday is normally the third Saturday of each month.
// Country-specific public holidays must be supplied by a verified calendar;
// this function does not guess holidays or silently choose between alternatives.
export function getSuperSaturdaySchedule(year, month, holidayDates = []) {
  if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new RangeError("year must be an integer from 2000 to 2200");
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new RangeError("month must be an integer from 1 to 12");
  const holidays = new Set(holidayDates);
  const saturdays = [];
  for (let day = 1; day <= 31; day++) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() !== month - 1) break;
    if (date.getUTCDay() === 6) saturdays.push(date.toISOString().slice(0, 10));
  }
  const primary = saturdays[2];
  const alternatives = [saturdays[1], saturdays[3]].filter(Boolean);
  return Object.freeze({
    primary,
    primaryIsPublicHoliday: holidays.has(primary),
    alternatives: holidays.has(primary) ? alternatives.filter((date) => !holidays.has(date)) : [],
    requiresSelection: holidays.has(primary),
  });
}

export function getMessageLimit(planId, isSuperSaturday = false) {
  const plan = getPlan(planId);
  return isSuperSaturday ? plan.superSaturdayMessages : plan.dailyMessages;
}
