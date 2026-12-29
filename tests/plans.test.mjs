import test from "node:test";
import assert from "node:assert/strict";
import { PLAN_CATALOG, getPlan, getSuperSaturdaySchedule } from "../worker/src/plans.js";

test("subscription catalog contains the five agreed paid plans", () => {
  assert.deepEqual(["basic","plus","pro","max","business"].map((id) => PLAN_CATALOG[id].priceEUR), [5,21,50,100,500]);
});

test("Business includes ten seats and unknown plan falls back to Free", () => {
  assert.equal(PLAN_CATALOG.business.seatsIncluded, 10);
  assert.equal(getPlan("not-a-plan").id, "free");
});

test("Super Saturday is the third Saturday of the month", () => {
  const schedule = getSuperSaturdaySchedule(2027, 1);
  assert.equal(schedule.primary, "2027-01-16");
  assert.equal(schedule.primaryIsPublicHoliday, false);
  assert.equal(schedule.date, "2027-01-16");
  assert.equal(schedule.requiresSelection, false);
});

test("when the third Saturday is a holiday, move to the fourth", () => {
  const schedule = getSuperSaturdaySchedule(2027, 1, ["2027-01-16","2027-01-09"]);
  assert.equal(schedule.primaryIsPublicHoliday, true);
  assert.equal(schedule.date, "2027-01-23");
  assert.equal(schedule.requiresSelection, false);
});

test("invalid calendar arguments are rejected", () => {
  assert.throws(() => getSuperSaturdaySchedule(2027, 13), RangeError);
  assert.throws(() => getSuperSaturdaySchedule(1999, 1), RangeError);
});
