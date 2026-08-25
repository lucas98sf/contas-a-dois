import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateMonth,
  calculateTimeline,
  cloneMonth,
  parseBackup,
  parseLocalizedMoney,
  validateBackup,
} from "../app/calculations.mjs";

const month = (overrides = {}) => ({
  id: "m1",
  key: "2026-01",
  salaryA: 1_200_000,
  salaryB: 270_000,
  splitMode: "salary",
  manualShareA: 8_000,
  expenses: [{ id: "e1", label: "Casa", paidA: 330_952, paidB: 63_186 }],
  settlements: [],
  ...overrides,
});

test("usa a proporção salarial exata", () => {
  const result = calculateMonth(month());
  assert.equal(result.targetA, 321_745);
  assert.equal(result.targetB, 72_393);
  assert.equal(result.monthBalance, 9_207);
  assert.equal(result.targetA + result.targetB, result.total);
});

test("permite o rateio manual 80/20", () => {
  const result = calculateMonth(month({ splitMode: "manual" }));
  assert.equal(result.targetA, 315_310);
  assert.equal(result.targetB, 78_828);
  assert.equal(result.monthBalance, 15_642);
});

test("permite rateio 50/50 em uma despesa específica", () => {
  const result = calculateMonth(
    month({
      expenses: [{
        id: "food",
        label: "Comida",
        paidA: 10_000,
        paidB: 0,
        splitMode: "manual",
        manualShareA: 5_000,
      }],
    }),
  );
  assert.equal(result.targetA, 5_000);
  assert.equal(result.targetB, 5_000);
  assert.equal(result.targetA + result.targetB, result.total);
});

test("aceita um total geral informado por uma pessoa", () => {
  const result = calculateMonth(
    month({
      splitMode: "manual",
      manualShareA: 5_000,
      expenses: [
        { id: "rent", label: "Aluguel", paidA: 100_000, paidB: 0 },
        { id: "general-b", label: "Geral", paidA: 0, paidB: 40_000, generalFor: "B" },
      ],
    }),
  );
  assert.equal(result.total, 140_000);
  assert.equal(result.paidA, 100_000);
  assert.equal(result.paidB, 40_000);
  assert.equal(result.targetA + result.targetB, result.total);
});

test("inclui despesas fixas a partir do mês configurado", () => {
  const months = [
    month({ id: "jan", key: "2026-01", expenses: [] }),
    month({ id: "feb", key: "2026-02", expenses: [] }),
  ];
  const fixed = [{
    id: "rent",
    label: "Aluguel",
    paidA: 100_000,
    paidB: 0,
    splitMode: "inherit",
    manualShareA: 5_000,
    startKey: "2026-02",
  }];
  const result = calculateTimeline(months, fixed);
  assert.equal(result[0].total, 0);
  assert.equal(result[1].total, 100_000);
});

test("conserva cada centavo no arredondamento", () => {
  const result = calculateMonth(
    month({
      splitMode: "manual",
      manualShareA: 5_000,
      expenses: [{ id: "e", label: "Centavo", paidA: 1, paidB: 0 }],
    }),
  );
  assert.equal(result.targetA, 1);
  assert.equal(result.targetB, 0);
  assert.equal(result.targetA + result.targetB, 1);
});

test("recusa salários zerados sem criar saldo enganoso", () => {
  const result = calculateMonth(month({ salaryA: 0, salaryB: 0 }));
  assert.equal(result.valid, false);
  assert.equal(result.monthBalance, 0);
});

test("recalcula o histórico e preserva acertos", () => {
  const january = month({
    id: "jan",
    key: "2026-01",
    splitMode: "manual",
    manualShareA: 5_000,
    expenses: [{ id: "e1", label: "Casa", paidA: 10_000, paidB: 0 }],
  });
  const february = month({
    id: "feb",
    key: "2026-02",
    splitMode: "manual",
    manualShareA: 5_000,
    expenses: [{ id: "e2", label: "Casa", paidA: 10_000, paidB: 0 }],
    settlements: [{ id: "s", date: "2026-02-28", direction: "B_TO_A", amount: 7_000, note: "" }],
  });
  assert.equal(calculateTimeline([february, january]).at(-1).cumulative, 3_000);

  const corrected = {
    ...january,
    expenses: [{ ...january.expenses[0], paidA: 0, paidB: 10_000 }],
  };
  assert.equal(calculateTimeline([february, corrected]).at(-1).cumulative, -7_000);
});

test("um acerto pode zerar ou inverter o credor", () => {
  const result = calculateTimeline([
    month({
      splitMode: "manual",
      manualShareA: 5_000,
      expenses: [{ id: "e", label: "Casa", paidA: 10_000, paidB: 0 }],
      settlements: [{ id: "s", date: "2026-01-31", direction: "B_TO_A", amount: 6_000, note: "" }],
    }),
  ])[0];
  assert.equal(result.cumulative, -1_000);
});

test("duplicação copia despesas, mas nunca acertos", () => {
  let n = 0;
  const cloned = cloneMonth(
    month({ settlements: [{ id: "s", date: "2026-01-01", direction: "B_TO_A", amount: 100, note: "" }] }),
    "2026-02",
    () => `id-${++n}`,
  );
  assert.equal(cloned.key, "2026-02");
  assert.equal(cloned.expenses.length, 1);
  assert.notEqual(cloned.expenses[0].id, "e1");
  assert.deepEqual(cloned.settlements, []);
});

test("aceita moeda em formato brasileiro", () => {
  assert.equal(parseLocalizedMoney("R$ 1.234,56"), 123_456);
  assert.equal(parseLocalizedMoney("1234.56"), 123_456);
});

test("aceita moeda em formato internacional e exibição sem separador", () => {
  assert.equal(parseLocalizedMoney("$1,234.56"), 123_456);
  assert.equal(parseLocalizedMoney("1,234"), 123_400);
  assert.equal(parseLocalizedMoney("12.000"), 1_200_000);
  assert.equal(parseLocalizedMoney("12000"), 1_200_000);
});

test("faz round-trip do backup e rejeita dados inválidos", () => {
  const backup = {
    schemaVersion: 3,
    profile: { personA: "A", personB: "B", defaultSalaryA: 100, defaultSalaryB: 200 },
    months: [month()],
    fixedExpenses: [],
    expenseDefaults: {
      modeA: "itemized",
      modeB: "general",
      presets: [{ id: "p1", label: "Casa", forA: true, forB: false }],
    },
  };
  assert.equal(validateBackup(backup), true);
  assert.deepEqual(parseBackup(JSON.stringify(backup)), backup);
  const migrated = parseBackup(JSON.stringify({
    schemaVersion: 2,
    profile: backup.profile,
    months: backup.months,
    fixedExpenses: [],
  }));
  assert.equal(migrated.schemaVersion, 3);
  assert.deepEqual(migrated.fixedExpenses, []);
  assert.deepEqual(migrated.expenseDefaults, {
    modeA: "itemized",
    modeB: "itemized",
    presets: [{ id: "preset-1", label: "Casa", forA: true, forB: true }],
  });
  assert.equal(validateBackup({ ...backup, months: [] }), false);
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, schemaVersion: 4 })));
});
