const isFiniteNonNegative = (value) =>
  Number.isFinite(value) && Number.isInteger(value) && value >= 0;

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function validateBackup(value) {
  if (!isRecord(value) || ![1, 2, 3].includes(value.schemaVersion)) return false;
  if (!isRecord(value.profile) || !Array.isArray(value.months) || value.months.length === 0) return false;
  if (value.schemaVersion >= 2 && !Array.isArray(value.fixedExpenses)) return false;

  if (value.schemaVersion === 3) {
    const defaults = value.expenseDefaults;
    if (
      !isRecord(defaults) ||
      !["itemized", "general"].includes(defaults.modeA) ||
      !["itemized", "general"].includes(defaults.modeB) ||
      !Array.isArray(defaults.presets)
    ) return false;

    const presetIds = new Set();
    for (const preset of defaults.presets) {
      if (
        !isRecord(preset) ||
        typeof preset.id !== "string" ||
        presetIds.has(preset.id) ||
        typeof preset.label !== "string" ||
        !preset.label.trim() ||
        typeof preset.forA !== "boolean" ||
        typeof preset.forB !== "boolean"
      ) return false;
      presetIds.add(preset.id);
    }
  }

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
        !isFiniteNonNegative(expense.paidB) ||
        (expense.splitMode !== undefined && !["inherit", "manual"].includes(expense.splitMode)) ||
        (expense.manualShareA !== undefined &&
          (!Number.isInteger(expense.manualShareA) ||
            expense.manualShareA < 0 ||
            expense.manualShareA > 10000)) ||
        (expense.generalFor !== undefined && !["A", "B"].includes(expense.generalFor))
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

  for (const expense of value.fixedExpenses ?? []) {
    if (
      !isRecord(expense) ||
      typeof expense.id !== "string" ||
      typeof expense.label !== "string" ||
      !isFiniteNonNegative(expense.paidA) ||
      !isFiniteNonNegative(expense.paidB) ||
      typeof expense.startKey !== "string" ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(expense.startKey) ||
      !["inherit", "manual"].includes(expense.splitMode) ||
      !Number.isInteger(expense.manualShareA) ||
      expense.manualShareA < 0 ||
      expense.manualShareA > 10000 ||
      (expense.generalFor !== undefined && !["A", "B"].includes(expense.generalFor))
    ) return false;
  }
  return true;
}

function inferExpenseDefaults(value) {
  const labels = new Map();
  const expenses = [
    ...value.months.flatMap((month) => month.expenses),
    ...(value.fixedExpenses ?? []),
  ];

  for (const expense of expenses) {
    const label = expense.label.trim();
    if (!label || expense.generalFor) continue;
    const normalized = label.toLocaleLowerCase("pt-BR");
    const current = labels.get(normalized) ?? {
      id: `preset-${labels.size + 1}`,
      label,
      forA: false,
      forB: false,
    };
    current.forA ||= expense.paidA > 0;
    current.forB ||= expense.paidB > 0;
    labels.set(normalized, current);
  }

  return {
    modeA: "itemized",
    modeB: "itemized",
    presets: [...labels.values()],
  };
}

export function parseBackup(text) {
  const parsed = JSON.parse(text);
  if (!validateBackup(parsed)) throw new Error("Backup inválido");
  if (parsed.schemaVersion === 3) return parsed;

  const versionTwo = parsed.schemaVersion === 1
    ? {
      ...parsed,
      schemaVersion: 2,
      fixedExpenses: [],
      months: parsed.months.map((month) => ({
        ...month,
        expenses: month.expenses.map((expense) => ({
          ...expense,
          splitMode: expense.splitMode ?? "inherit",
          manualShareA: expense.manualShareA ?? 5000,
        })),
      })),
    }
    : parsed;

  return {
    ...versionTwo,
    schemaVersion: 3,
    expenseDefaults: inferExpenseDefaults(versionTwo),
  };
}

export function parseLocalizedMoney(value) {
  const text = String(value ?? "")
    .trim()
    .replace(/\s/g, "")
    .replace(/^(R\$|US\$|\$)/i, "")
    .replace(/[^0-9.,-]/g, "");
  if (!text) return 0;
  if (text.includes("-")) return 0;

  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  let decimalSeparator = "";
  if (lastComma >= 0 && lastDot >= 0) {
    decimalSeparator = lastComma > lastDot ? "," : ".";
  } else {
    const separator = lastComma >= 0 ? "," : lastDot >= 0 ? "." : "";
    if (separator) {
      const parts = text.split(separator);
      const finalDigits = parts.at(-1)?.length ?? 0;
      if (parts.length === 2 && finalDigits > 0 && finalDigits <= 2) decimalSeparator = separator;
    }
  }

  let normalized;
  if (decimalSeparator) {
    const decimalIndex = text.lastIndexOf(decimalSeparator);
    const integerPart = text.slice(0, decimalIndex).replace(/[.,]/g, "");
    const decimalPart = text.slice(decimalIndex + 1).replace(/[.,]/g, "");
    normalized = `${integerPart || "0"}.${decimalPart}`;
  } else {
    normalized = text.replace(/[.,]/g, "");
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100);
}

export function calculateMonth(month, fixedExpenses = []) {
  const recurring = Array.isArray(fixedExpenses)
    ? fixedExpenses.filter((expense) => expense.startKey <= month.key)
    : [];
  const expenses = [
    ...(Array.isArray(month.expenses) ? month.expenses : []),
    ...recurring,
  ];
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

  let inheritedTotal = 0;
  let customTargetA = 0;
  for (const expense of expenses) {
    const expenseTotal =
      (isFiniteNonNegative(expense.paidA) ? expense.paidA : 0) +
      (isFiniteNonNegative(expense.paidB) ? expense.paidB : 0);
    if (expense.splitMode === "manual") {
      if (
        !Number.isInteger(expense.manualShareA) ||
        expense.manualShareA < 0 ||
        expense.manualShareA > 10000
      ) {
        return {
          valid: false,
          error: "Uma despesa tem percentual inválido.",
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
      customTargetA += Math.round(expenseTotal * (expense.manualShareA / 10000));
    } else {
      inheritedTotal += expenseTotal;
    }
  }

  const targetA = Math.round(inheritedTotal * shareA) + customTargetA;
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

export function calculateTimeline(months, fixedExpenses = []) {
  let cumulative = 0;
  return [...months]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((month) => {
      const calculation = calculateMonth(month, fixedExpenses);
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
