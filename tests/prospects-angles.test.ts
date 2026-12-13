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
