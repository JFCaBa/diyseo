import assert from "node:assert/strict";
import test from "node:test";
import { pickAngle, planAngleSave } from "../lib/prospects/angles";

test("pickAngle returns null without angles", () => {
  assert.equal(pickAngle([], {}), null);
});

test("pickAngle picks the least used, ties by position", () => {
  const active = [
    { id: "a", position: 0 },
    { id: "b", position: 1 },
    { id: "c", position: 2 },
  ];
  assert.equal(pickAngle(active, { a: 2, b: 1, c: 1 }), "b");
  assert.equal(pickAngle(active, {}), "a");
});

test("planAngleSave creates, updates in order and archives the rest", () => {
  const plan = planAngleSave(
    ["x", "y"],
    [
      { id: "y", name: "Y", guidance: "g" },
      { name: "N", guidance: "n" },
    ],
  );
  assert.deepEqual(plan, {
    update: [{ id: "y", name: "Y", guidance: "g", position: 0 }],
    create: [{ name: "N", guidance: "n", position: 1 }],
    archive: ["x"],
  });
});

test("planAngleSave refuses an unknown id and a fourth angle", () => {
  assert.equal(planAngleSave(["x"], [{ id: "z", name: "Z", guidance: "g" }]), "unknown_angle");
  const four = [1, 2, 3, 4].map((n) => ({ name: `N${n}`, guidance: "g" }));
  assert.equal(planAngleSave([], four), "too_many");
});

test("planAngleSave refuses a duplicated id", () => {
  assert.equal(
    planAngleSave(["x"], [
      { id: "x", name: "A", guidance: "g" },
      { id: "x", name: "B", guidance: "g" },
    ]),
    "unknown_angle",
  );
});

test("planAngleSave archives everything when nothing is submitted", () => {
  assert.deepEqual(planAngleSave(["x", "y"], []), { create: [], update: [], archive: ["x", "y"] });
});

test("planAngleSave accepts exactly three new angles", () => {
  const three = [1, 2, 3].map((n) => ({ name: `N${n}`, guidance: "g" }));
  const plan = planAngleSave([], three);
  assert.notEqual(typeof plan, "string");
  assert.deepEqual((plan as { create: { position: number }[] }).create.map((c) => c.position), [0, 1, 2]);
});

import { ProspectProfileSchema } from "../lib/validations";

const baseProfile = {
  siteId: "s1",
  offer: "SEO blogs",
  target: "Academies",
  dailyLimit: "10",
  language: "es",
  country: "es",
  signature: "Jose, DIYSEO - diyseo.online",
};

test("ProspectProfileSchema parses angles from JSON", () => {
  const parsed = ProspectProfileSchema.parse({ ...baseProfile, angles: '[{"name":"A","guidance":"g"}]' });
  assert.deepEqual(parsed.angles, [{ name: "A", guidance: "g" }]);
  assert.deepEqual(ProspectProfileSchema.parse(baseProfile).angles, []);
});

test("ProspectProfileSchema rejects bad angles", () => {
  const nope = ProspectProfileSchema.safeParse({ ...baseProfile, angles: "nope" });
  assert.equal(nope.success, false);
  assert.equal(
    !nope.success && nope.error.issues[0]?.message,
    "Each angle needs a name (up to 60 characters) and a guidance (up to 600 characters).",
  );
  const blank = ProspectProfileSchema.safeParse({ ...baseProfile, angles: '[{"name":" ","guidance":"g"}]' });
  assert.equal(blank.success, false);
  const four = JSON.stringify([1, 2, 3, 4].map((n) => ({ name: `n${n}`, guidance: "g" })));
  const many = ProspectProfileSchema.safeParse({ ...baseProfile, angles: four });
  assert.equal(many.success, false);
  assert.equal(!many.success && many.error.issues[0]?.message, "You can have at most 3 angles.");
});
