// Tabi subscription catalog: names and prices. Message limits live in the
// plan_limits table so the owner can change them without a new release.
export const PLAN_CATALOG = Object.freeze({
  free: Object.freeze({ id:"free", name:"Free", priceEUR:0, billing:"free", description:"Бесплатный базовый доступ к Tabi.", seatsIncluded:1 }),
  basic: Object.freeze({ id:"basic", name:"Basic", priceEUR:5, billing:"monthly", description:"Базовый доступ к Tabi. Ограниченные функции и лимиты.", seatsIncluded:1 }),
  plus: Object.freeze({ id:"plus", name:"Plus", priceEUR:21, billing:"monthly", description:"Больше возможностей и увеличенные лимиты.", seatsIncluded:1 }),
  pro: Object.freeze({ id:"pro", name:"Pro", priceEUR:50, billing:"monthly", description:"Расширенные функции и высокие лимиты.", seatsIncluded:1 }),
  max: Object.freeze({ id:"max", name:"Max", priceEUR:100, billing:"monthly", description:"Максимальные возможности для индивидуального пользователя.", seatsIncluded:1 }),
  business: Object.freeze({ id:"business", name:"Business", priceEUR:500, billing:"monthly", description:"Тариф для компаний, команд и организаций.", seatsIncluded:10 }),
});

export function getPlan(planId) {
  return PLAN_CATALOG[String(planId || "free").toLowerCase()] || PLAN_CATALOG.free;
}

// Super Saturday is normally the third Saturday of each month.
// Country-specific public holidays must be supplied by a verified calendar;
// this function does not guess holidays. If the third Saturday is a holiday,
// the owner's rule moves the event to the fourth.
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
  const moved = holidays.has(primary);
  // No rule exists for a fourth Saturday that is a holiday too: the owner decides.
  const date = !moved ? primary : holidays.has(saturdays[3]) ? null : saturdays[3];
  return Object.freeze({
    primary,
    primaryIsPublicHoliday: moved,
    date,
    requiresSelection: date === null,
  });
}
