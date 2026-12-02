"use strict";
const assert = require("node:assert/strict");
const {test} = require("node:test");
require("./warehouse-data.js");
require("./motion.js");
const {EPS, Reservations} = WarehouseMotion;

test("Multi-cell footprints and shared resources keep their booking times", () => {
  const bookings = new Reservations();
  const box = [2.6, 2.6, 3.4, 3.4];
  bookings.add(bookings.blocks([box], ["port"], 0, 3), 4, "parked");
  const candidate = bookings.blocks([box], ["port"], 3, 6);
  assert.equal(bookings.earliest(candidate, 0, "next"), 4.025);
  assert.equal(bookings.earliest(candidate, 0, "next", 4), null);
  assert.equal(bookings.earliest(candidate, 0, "parked"), 0);
  assert.equal(bookings.earliest(candidate, 0, "next", 90, ["parked"]), 0);
  const resourceOnly = bookings.blocks([[4.1, 4.1, 4.4, 4.4]], ["port"], 3, 6);
  assert.equal(bookings.earliest(resourceOnly, 0, "next"), 4.025);
});

test("A released indefinite hold is visible immediately across all its cells", () => {
  const bookings = new Reservations();
  const box = [2.6, 2.6, 3.4, 3.4];
  const [hold] = bookings.add(bookings.blocks([box], [], 0, Infinity), 0, "parked");
  const candidate = bookings.blocks([box], [], 0, 4);
  assert.equal(bookings.earliest(candidate, 0, "next"), null);
  hold.t1 = 2;
  assert.equal(bookings.earliest(candidate, 0, "next"), 2.025);
  const boundary = bookings.blocks([box], [], 0, EPS);
  assert.equal(bookings.earliest(boundary, 0, "next", 0), 0);
});

test("An already cleared interval does not add a second departure gap", () => {
  const bookings = new Reservations();
  const box = [2.6, 2.6, 3.4, 3.4];
  bookings.add(bookings.blocks([box], [], 0, 1), 0, "first");
  bookings.add(bookings.blocks([box], [], 0.5, 1.01), 0, "second");
  const candidate = bookings.blocks([box], [], 0, 4);
  assert.equal(bookings.earliest(candidate, 0, "next"), 1.025);
});
