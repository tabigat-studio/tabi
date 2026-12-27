import test from "node:test";
import assert from "node:assert/strict";
import { PLAN_CATALOG, getMessageLimit, getPlan, getSuperSaturdaySchedule } from "../worker/src/plans.js";

test("subscription catalog contains the five agreed paid plans", () => {
  assert.deepEqual(["basic","plus","pro","max","business"].map((id) => PLAN_CATALOG[id].priceEUR), [5,21,50,100,500]);
});

test("only confirmed message quotas are published; unknown quotas stay null", () => {
  assert.equal(getMessageLimit("free"), 27);
  assert.equal(getMessageLimit("free", true), 163);
  assert.equal(getMessageLimit("basic", true), 221);
  assert.equal(getMessageLimit("basic"), null);
  assert.equal(getMessageLimit("plus"), null);
  assert.equal(getMessageLimit("plus", true), null);
  assert.equal(getMessageLimit("pro"), 567);
  assert.equal(getMessageLimit("pro", true), 678);
  assert.equal(getMessageLimit("max"), 1111);
  assert.equal(getMessageLimit("max", true), 10000);
  assert.equal(getMessageLimit("business"), null);
});

test("Business includes ten seats and unknown plan falls back to Free", () => {
  assert.equal(PLAN_CATALOG.business.seatsIncluded, 10);
  assert.equal(getPlan("not-a-plan").id, "free");
});

test("Super Saturday is the third Saturday of the month", () => {
  const schedule = getSuperSaturdaySchedule(2027, 1);
  assert.equal(schedule.primary, "2027-01-16");
  assert.equal(schedule.primaryIsPublicHoliday, false);
  assert.deepEqual(schedule.alternatives, []);
  assert.equal(schedule.requiresSelection, false);
});

test("when the third Saturday is a holiday, return valid second/fourth Saturday alternatives", () => {
  const schedule = getSuperSaturdaySchedule(2027, 1, ["2027-01-16","2027-01-09"]);
  assert.equal(schedule.primaryIsPublicHoliday, true);
  assert.deepEqual(schedule.alternatives, ["2027-01-23"]);
  assert.equal(schedule.requiresSelection, true);
});

test("invalid calendar arguments are rejected", () => {
  assert.throws(() => getSuperSaturdaySchedule(2027, 13), RangeError);
  assert.throws(() => getSuperSaturdaySchedule(1999, 1), RangeError);
});
