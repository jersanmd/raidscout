import { describe, expect, it } from "vitest";
import { isStackable } from "./stack";

describe("isStackable", () => {
  it("не даёт стек броне и оружию", () => {
    for (const g of ["Armor", "Weapon", "Shield", "Sword 1H", "Bow", "Dagger", "Staff"]) {
      expect(isStackable({ gear_type: g })).toBe(false);
    }
  });

  it("даёт стек расходникам и бижутерии", () => {
    expect(isStackable({ gear_type: null })).toBe(true);
    expect(isStackable({ gear_type: "Jewelry" })).toBe(true);
    expect(isStackable({})).toBe(true);
  });

  it("колонка stackable важнее догадки по gear_type", () => {
    expect(isStackable({ stackable: true, gear_type: "Armor" })).toBe(true);
    expect(isStackable({ stackable: false, gear_type: null })).toBe(false);
  });
});
