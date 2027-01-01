// まだ確定していない文字の届け出先。欄がなくなったあとに届け出が残らないことと、届けた順で答えが変わらないこと。
import { afterEach, expect, test } from "vitest";
import {
  type FieldState,
  fieldState,
  firstRejected,
  hasUnsettled,
  reportField,
} from "../../src/web/unsettled.ts";

/** 画面の並びの位置だけを持つ、欄の代わり */
const fieldAt = (place: number) =>
  ({
    place,
    DOCUMENT_POSITION_PRECEDING: 2,
    DOCUMENT_POSITION_FOLLOWING: 4,
    compareDocumentPosition: (other: { place: number }) =>
      other.place === place ? 0 : other.place < place ? 2 : 4,
  }) as unknown as HTMLElement;

const SETTLED: FieldState = { unfinished: false, rejected: undefined };
const TYPING: FieldState = { unfinished: true, rejected: undefined };
const refused = (rejected: string): FieldState => ({ unfinished: true, rejected });

let withdrawals: (() => void)[] = [];
const report = (field: HTMLElement, state: FieldState) => {
  const withdraw = reportField(field, { ...state });
  withdrawals.push(withdraw);
  return withdraw;
};
afterEach(() => {
  for (const withdraw of withdrawals) withdraw();
  withdrawals = [];
  expect(hasUnsettled()).toBe(false);
});

test("確定した欄だけなら、残っていない。届けていない欄とは区別する", () => {
  const field = fieldAt(1);
  expect(fieldState(field)).toBeUndefined();
  report(field, SETTLED);
  expect(fieldState(field)).toEqual(SETTLED);
  expect(hasUnsettled()).toBe(false);
  expect(firstRejected()).toBeUndefined();
});

test("打ちかけの欄は残っているが、断られてはいない", () => {
  report(fieldAt(1), SETTLED);
  report(fieldAt(2), TYPING);
  expect(hasUnsettled()).toBe(true);
  expect(firstRejected()).toBeUndefined();
});

test("打ちかけでなくても、断られた理由があれば、残っている", () => {
  report(fieldAt(1), { unfinished: false, rejected: "使えません" });
  expect(hasUnsettled()).toBe(true);
  expect(firstRejected()?.reason).toBe("使えません");
});

test("欄がなくなったら、届け出も消える", () => {
  const field = fieldAt(1);
  const withdraw = report(field, refused("使えません"));
  withdraw();
  expect(fieldState(field)).toBeUndefined();
  expect(hasUnsettled()).toBe(false);
  expect(firstRejected()).toBeUndefined();
});

test.each([
  ["届け直す前に取り消す", true],
  ["届け直したあとで取り消す", false],
])("同じ欄が届け直したら、新しいほうだけが残る: %s", (_title, isBefore) => {
  const field = fieldAt(1);
  const withdraw = report(field, refused("使えません"));
  if (isBefore) withdraw();
  report(field, TYPING);
  if (!isBefore) withdraw();
  expect(fieldState(field)).toEqual(TYPING);
  expect(firstRejected()).toBeUndefined();
});

test.each([[[1, 2, 3]], [[3, 2, 1]], [[2, 3, 1]], [[2, 1, 3]]])(
  "断られた欄がいくつもあれば、届けた順 %j によらず、画面の並びで先のものを返す",
  (order) => {
    report(fieldAt(0), TYPING);
    const fields = new Map(order.map((place) => [place, fieldAt(place)]));
    const withdraw = new Map([...fields].map(([place, f]) => [place, report(f, refused(`理由 ${place}`))]));
    for (const place of [1, 2, 3]) {
      expect(firstRejected()).toEqual({ field: fields.get(place), reason: `理由 ${place}` });
      withdraw.get(place)?.();
    }
    expect(firstRejected()).toBeUndefined();
  },
);
