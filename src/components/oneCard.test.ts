import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_RANK, claimCard } from "./oneCard.ts";

const card = () => {
  const c = { open: true, close: () => void (c.open = false) };
  return c;
};

test("opening a card closes the one already open", () => {
  const a = card();
  const b = card();
  claimCard(a.close);
  claimCard(b.close);
  assert.deepEqual([a.open, b.open], [false, true]);
});

test("one click on two things opens only the higher ranked, in either order", () => {
  const click = new Event("click");
  const ship = card();
  const plane = card();
  assert.equal(claimCard(ship.close, CARD_RANK.ship, click), true);
  assert.equal(claimCard(plane.close, CARD_RANK.plane, click), true);
  assert.equal(ship.open, false);

  const next = new Event("click");
  const flood = card();
  const gauge = card();
  assert.equal(claimCard(flood.close, CARD_RANK.flood, next), true);
  assert.equal(claimCard(gauge.close, CARD_RANK.gauge, next), false);
  assert.equal(flood.open, true);
});

test("a card claiming again stays open", () => {
  const a = card();
  claimCard(a.close);
  claimCard(a.close);
  assert.equal(a.open, true);
});
