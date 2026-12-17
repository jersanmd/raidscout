import { describe, it, expect } from "vitest";
import { validateTransfer } from "./transferRules";

const base = {
  toMemberId: "m2", myMemberId: "m1", points: 20, kind: "gift" as const,
  currency: "", amount: "", description: "за помощь в рейде", proofUrl: "",
};
const limits = { allowedKinds: ["gift"], maxPoints: 200, requireProof: false };

describe("правила передачи DKP", () => {
  it("подарок проходит", () => expect(validateTransfer(base, limits)).toBeNull());
  it("нужен получатель", () => expect(validateTransfer({ ...base, toMemberId: "" }, limits)).toBe("Pick who receives the points."));
  it("нельзя себе", () => expect(validateTransfer({ ...base, toMemberId: "m1" }, limits)).toBe("You cannot transfer to yourself."));
  it("ноль очков", () => expect(validateTransfer({ ...base, points: 0 }, limits)).toBe("Enter how many DKP to transfer."));
  it("отрицательные очки", () => expect(validateTransfer({ ...base, points: -5 }, limits)).toBe("Enter how many DKP to transfer."));
  it("NaN от мусора в поле", () => expect(validateTransfer({ ...base, points: NaN }, limits)).toBe("Enter how many DKP to transfer."));
  it("свыше лимита клана", () => expect(validateTransfer({ ...base, points: 201 }, limits)).toBe("Only up to 200 DKP per transfer."));
  it("нужно описание", () => expect(validateTransfer({ ...base, description: "   " }, limits)).toBe("Write what the points are for."));
  it("способ не разрешён админом", () => expect(validateTransfer({ ...base, kind: "real_money" as const }, limits)).toBe("This payment method is not allowed."));

  it("продажа требует валюту и сумму", () => {
    const l = { ...limits, allowedKinds: ["gift", "real_money"] };
    expect(validateTransfer({ ...base, kind: "real_money" as const }, l)).toBe("This is a sale: set the currency and the amount.");
    expect(validateTransfer({ ...base, kind: "real_money" as const, currency: "RUB", amount: "0" }, l)).toBe("This is a sale: set the currency and the amount.");
    expect(validateTransfer({ ...base, kind: "real_money" as const, currency: "RUB", amount: "300" }, l)).toBeNull();
  });

  it("продажа без подтверждения, когда оно обязательно", () => {
    const l = { allowedKinds: ["gift", "real_money"], maxPoints: 200, requireProof: true };
    const draft = { ...base, kind: "real_money" as const, currency: "RUB", amount: "300" };
    expect(validateTransfer(draft, l)).toBe("Add a link to the payment confirmation.");
    expect(validateTransfer({ ...draft, proofUrl: "https://pay/1" }, l)).toBeNull();
  });

  it("подарок не просит подтверждение оплаты", () => {
    expect(validateTransfer(base, { ...limits, requireProof: true })).toBeNull();
  });
});
