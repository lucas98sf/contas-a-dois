const isFiniteNonNegative = (value) =>
  Number.isFinite(value) && Number.isInteger(value) && value >= 0;

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function validateBackup(value) {
  if (!isRecord(value) || value.schemaVersion !== 1) return false;
  if (!isRecord(value.profile) || !Array.isArray(value.months) || value.months.length === 0) return false;

  const profile = value.profile;
  if (
    typeof profile.personA !== "string" ||
    typeof profile.personB !== "string" ||
    !isFiniteNonNegative(profile.defaultSalaryA) ||
    !isFiniteNonNegative(profile.defaultSalaryB)
  ) return false;

  const keys = new Set();
  for (const candidate of value.months) {
    if (
      !isRecord(candidate) ||
      typeof candidate.id !== "string" ||
      typeof candidate.key !== "string" ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(candidate.key) ||
      keys.has(candidate.key) ||
      !isFiniteNonNegative(candidate.salaryA) ||
      !isFiniteNonNegative(candidate.salaryB) ||
      !["salary", "manual"].includes(candidate.splitMode) ||
      !Number.isInteger(candidate.manualShareA) ||
      candidate.manualShareA < 0 ||
      candidate.manualShareA > 10000 ||
      !Array.isArray(candidate.expenses) ||
      !Array.isArray(candidate.settlements)
    ) return false;
    keys.add(candidate.key);

    for (const expense of candidate.expenses) {
      if (
        !isRecord(expense) ||
        typeof expense.id !== "string" ||
        typeof expense.label !== "string" ||
        !isFiniteNonNegative(expense.paidA) ||
        !isFiniteNonNegative(expense.paidB)
      ) return false;
    }

    for (const settlement of candidate.settlements) {
      if (
        !isRecord(settlement) ||
        typeof settlement.id !== "string" ||
        typeof settlement.date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(settlement.date) ||
        !["A_TO_B", "B_TO_A"].includes(settlement.direction) ||
        !isFiniteNonNegative(settlement.amount) ||
        typeof settlement.note !== "string"
      ) return false;
    }
  }
  return true;
}

export function parseBackup(text) {
  const parsed = JSON.parse(text);
  if (!validateBackup(parsed)) throw new Error("Backup inválido");
  return parsed;
}

export function parseLocalizedMoney(value) {
  const text = String(value ?? "").trim().replace(/\s/g, "").replace(/^R\$/i, "");
  if (!text) return 0;
  const normalized = text.includes(",")
    ? text.replace(/\./g, "").replace(",", ".")
    : text;
  const parsed = Number(normalized.replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100);
}

export function calculateMonth(month) {
  const expenses = Array.isArray(month.expenses) ? month.expenses : [];
  const paidA = expenses.reduce(
    (sum, expense) => sum + (isFiniteNonNegative(expense.paidA) ? expense.paidA : 0),
    0,
  );
  const paidB = expenses.reduce(
    (sum, expense) => sum + (isFiniteNonNegative(expense.paidB) ? expense.paidB : 0),
    0,
  );
  const total = paidA + paidB;

  let shareA = 0;
  let valid = true;
  let error = "";

  if (month.splitMode === "manual") {
    if (
      !Number.isInteger(month.manualShareA) ||
      month.manualShareA < 0 ||
      month.manualShareA > 10000
    ) {
      valid = false;
      error = "Informe um percentual entre 0% e 100%.";
    } else {
      shareA = month.manualShareA / 10000;
    }
  } else {
    const salaryA = isFiniteNonNegative(month.salaryA) ? month.salaryA : 0;
    const salaryB = isFiniteNonNegative(month.salaryB) ? month.salaryB : 0;
    const salaryTotal = salaryA + salaryB;
    if (salaryTotal <= 0) {
      valid = false;
      error = "Informe pelo menos um salário maior que zero.";
    } else {
      shareA = salaryA / salaryTotal;
    }
  }

  if (!valid) {
    return {
      valid,
      error,
      total,
      paidA,
      paidB,
      shareA: 0,
      shareB: 0,
      targetA: 0,
      targetB: 0,
      monthBalance: 0,
    };
  }

  const targetA = Math.round(total * shareA);
  const targetB = total - targetA;

  return {
    valid,
    error,
    total,
    paidA,
    paidB,
    shareA,
    shareB: 1 - shareA,
    targetA,
    targetB,
    monthBalance: paidA - targetA,
  };
}

export function settlementEffect(settlement) {
  const amount = isFiniteNonNegative(settlement.amount) ? settlement.amount : 0;
  return settlement.direction === "B_TO_A" ? -amount : amount;
}

export function calculateTimeline(months) {
  let cumulative = 0;
  return [...months]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((month) => {
      const calculation = calculateMonth(month);
      const settlementDelta = (month.settlements ?? []).reduce(
        (sum, settlement) => sum + settlementEffect(settlement),
        0,
      );
      cumulative += (calculation.valid ? calculation.monthBalance : 0) + settlementDelta;
      return {
        id: month.id,
        key: month.key,
        ...calculation,
        settlementDelta,
        cumulative,
      };
    });
}

export function cloneMonth(source, key, idFactory) {
  return {
    id: idFactory(),
    key,
    salaryA: source.salaryA,
    salaryB: source.salaryB,
    splitMode: source.splitMode,
    manualShareA: source.manualShareA,
    expenses: source.expenses.map((expense) => ({
      ...expense,
      id: idFactory(),
    })),
    settlements: [],
  };
}
