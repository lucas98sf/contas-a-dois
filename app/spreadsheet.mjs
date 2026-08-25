import { calculateTimeline, settlementEffect } from './calculations.mjs';

const MONEY_FORMAT = 'R$ #,##0.00;[Red]-R$ #,##0.00';
const PERCENT_FORMAT = '0.00%';
const MONTH_FORMAT = 'mmm/yyyy';
const DATE_FORMAT = 'dd/mm/yyyy';

const palette = {
  black: 'FF171717',
  charcoal: 'FF303030',
  silver: 'FFE8E8E6',
  soft: 'FFF6F6F4',
  white: 'FFFFFFFF',
  line: 'FFD5D5D1',
  muted: 'FF666663',
};

const cents = (value) => (Number.isFinite(value) ? value / 100 : 0);
const personName = (value, fallback) => String(value ?? '').trim() || fallback;

function monthDate(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(year, month - 1, 1, 12);
}

function calendarDate(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
}

function monthShareA(month) {
  if (month.splitMode === 'manual') return month.manualShareA / 10000;
  const salaryTotal = month.salaryA + month.salaryB;
  return salaryTotal > 0 ? month.salaryA / salaryTotal : 0;
}

function ruleLabel(month) {
  return month.splitMode === 'manual' ? 'Percentual manual' : 'Proporção salarial';
}

function situationLabel(balance, personA, personB) {
  if (balance > 0) return `${personB} deve a ${personA}`;
  if (balance < 0) return `${personA} deve a ${personB}`;
  return 'Quitado';
}

function transferLabel(balance, personA, personB) {
  if (balance > 0) return `${personB} → ${personA}`;
  if (balance < 0) return `${personA} → ${personB}`;
  return 'Nenhuma';
}

function addTitle(sheet, title, subtitle, lastColumn) {
  sheet.mergeCells(1, 1, 1, lastColumn);
  const titleCell = sheet.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = { bold: true, color: { argb: palette.white }, size: 18 };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: palette.black } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(1).height = 34;

  sheet.mergeCells(2, 1, 2, lastColumn);
  const subtitleCell = sheet.getCell(2, 1);
  subtitleCell.value = subtitle;
  subtitleCell.font = { color: { argb: palette.muted }, italic: true, size: 10 };
  subtitleCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
  sheet.getRow(2).height = 28;
}

function styleHeader(row) {
  row.height = 28;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: palette.white }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: palette.charcoal } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      bottom: { style: 'thin', color: { argb: palette.black } },
    };
  });
}

function styleBody(sheet, startRow, endRow, lastColumn) {
  for (let rowNumber = startRow; rowNumber <= endRow; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    row.height = 23;
    for (let column = 1; column <= lastColumn; column += 1) {
      const cell = row.getCell(column);
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: rowNumber % 2 === 0 ? palette.soft : palette.white },
      };
      cell.border = { bottom: { style: 'hair', color: { argb: palette.line } } };
      cell.alignment = { vertical: 'middle', wrapText: false };
    }
  }
}

function setNumberFormats(sheet, startRow, endRow, columns, format) {
  for (const column of columns) {
    for (let row = startRow; row <= endRow; row += 1) {
      sheet.getCell(row, column).numFmt = format;
    }
  }
}

function finishTable(sheet, headerRow, lastRow, lastColumn) {
  styleHeader(sheet.getRow(headerRow));
  if (lastRow >= headerRow + 1) styleBody(sheet, headerRow + 1, lastRow, lastColumn);
  sheet.autoFilter = {
    from: { row: headerRow, column: 1 },
    to: { row: headerRow, column: lastColumn },
  };
  sheet.views = [{ state: 'frozen', ySplit: headerRow, activeCell: `A${headerRow + 1}` }];
}

function activeExpenses(state, month) {
  return [
    ...month.expenses.map((expense) => ({ ...expense, source: 'Mensal' })),
    ...state.fixedExpenses
      .filter((expense) => expense.startKey <= month.key)
      .map((expense) => ({ ...expense, source: 'Fixa' })),
  ];
}

function allocateExpenseTargets(month, expenses, calculation) {
  if (!calculation.valid) return expenses.map(() => null);

  const shareA = monthShareA(month);
  const targets = expenses.map((expense) => {
    if (expense.splitMode !== 'manual') return null;
    const total = expense.paidA + expense.paidB;
    return Math.round(total * (expense.manualShareA / 10000));
  });
  const customTarget = targets.reduce((sum, value) => sum + (value ?? 0), 0);
  const inheritedIndexes = expenses
    .map((expense, index) => (expense.splitMode === 'manual' ? -1 : index))
    .filter((index) => index >= 0);

  for (const index of inheritedIndexes) {
    const expense = expenses[index];
    targets[index] = Math.round((expense.paidA + expense.paidB) * shareA);
  }

  if (inheritedIndexes.length > 0) {
    const expectedInherited = calculation.targetA - customTarget;
    const allocatedInherited = inheritedIndexes.reduce(
      (sum, index) => sum + (targets[index] ?? 0),
      0,
    );
    const adjustmentIndex = inheritedIndexes.at(-1);
    targets[adjustmentIndex] += expectedInherited - allocatedInherited;
  }

  return targets;
}

function buildSummarySheet(workbook, state, timeline, personA, personB) {
  const sheet = workbook.addWorksheet('Resumo mensal', {
    properties: { defaultRowHeight: 21 },
  });
  addTitle(
    sheet,
    'Contas a Dois — resumo mensal',
    `Saldos positivos indicam que ${personB} deve a ${personA}. Valores em reais.`,
    16,
  );
  sheet.addRow([]);
  sheet.addRow([
    'Mês',
    'Regra',
    `Salário — ${personA}`,
    `Salário — ${personB}`,
    `% ${personA}`,
    `% ${personB}`,
    'Total gasto',
    `Pago — ${personA}`,
    `Pago — ${personB}`,
    `Cota — ${personA}`,
    `Cota — ${personB}`,
    'Saldo do mês',
    'Efeito dos acertos',
    'Saldo acumulado',
    'Situação',
    'Para quitar até o mês',
  ]);

  const calculationByKey = new Map(timeline.map((calculation) => [calculation.key, calculation]));
  const months = [...state.months].sort((left, right) => left.key.localeCompare(right.key));
  for (const month of months) {
    const calculation = calculationByKey.get(month.key);
    if (!calculation) continue;
    sheet.addRow([
      monthDate(month.key),
      ruleLabel(month),
      cents(month.salaryA),
      cents(month.salaryB),
      calculation.valid ? calculation.shareA : null,
      calculation.valid ? calculation.shareB : null,
      cents(calculation.total),
      cents(calculation.paidA),
      cents(calculation.paidB),
      calculation.valid ? cents(calculation.targetA) : null,
      calculation.valid ? cents(calculation.targetB) : null,
      calculation.valid ? cents(calculation.monthBalance) : null,
      cents(calculation.settlementDelta),
      cents(calculation.cumulative),
      calculation.valid
        ? situationLabel(calculation.cumulative, personA, personB)
        : `Rateio inválido: ${calculation.error}`,
      calculation.valid ? cents(Math.abs(calculation.cumulative)) : null,
    ]);
  }

  const lastRow = sheet.rowCount;
  finishTable(sheet, 4, lastRow, 16);
  setNumberFormats(sheet, 5, lastRow, [3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 16], MONEY_FORMAT);
  setNumberFormats(sheet, 5, lastRow, [5, 6], PERCENT_FORMAT);
  setNumberFormats(sheet, 5, lastRow, [1], MONTH_FORMAT);
  sheet.columns = [
    { width: 13 }, { width: 22 }, { width: 18 }, { width: 18 },
    { width: 13 }, { width: 13 }, { width: 17 }, { width: 17 },
    { width: 17 }, { width: 17 }, { width: 17 }, { width: 17 },
    { width: 18 }, { width: 19 }, { width: 30 }, { width: 20 },
  ];
}

function buildExpensesSheet(workbook, state, timeline, personA, personB) {
  const sheet = workbook.addWorksheet('Despesas', {
    properties: { defaultRowHeight: 21 },
  });
  addTitle(
    sheet,
    'Despesas detalhadas',
    'Inclui despesas mensais e fixas aplicáveis a cada mês. As cotas fecham exatamente com o resumo mensal.',
    14,
  );
  sheet.addRow([]);
  sheet.addRow([
    'Mês',
    'Tipo',
    'Despesa',
    `Pago — ${personA}`,
    `Pago — ${personB}`,
    'Total',
    'Regra da despesa',
    `% ${personA}`,
    `% ${personB}`,
    `Cota — ${personA}`,
    `Cota — ${personB}`,
    `Saldo — ${personA}`,
    'Resultado',
    'Início da fixa',
  ]);

  const calculationByKey = new Map(timeline.map((calculation) => [calculation.key, calculation]));
  const months = [...state.months].sort((left, right) => left.key.localeCompare(right.key));
  for (const month of months) {
    const calculation = calculationByKey.get(month.key);
    if (!calculation) continue;
    const expenses = activeExpenses(state, month);
    const targets = allocateExpenseTargets(month, expenses, calculation);
    const inheritedShare = monthShareA(month);
    expenses.forEach((expense, index) => {
      const total = expense.paidA + expense.paidB;
      const shareA = expense.splitMode === 'manual'
        ? expense.manualShareA / 10000
        : inheritedShare;
      const targetA = targets[index];
      const targetB = targetA === null ? null : total - targetA;
      const balanceA = targetA === null ? null : expense.paidA - targetA;
      sheet.addRow([
        monthDate(month.key),
        expense.source,
        expense.label || 'Sem descrição',
        cents(expense.paidA),
        cents(expense.paidB),
        cents(total),
        expense.splitMode === 'manual' ? 'Percentual próprio' : 'Regra do mês',
        calculation.valid ? shareA : null,
        calculation.valid ? 1 - shareA : null,
        targetA === null ? null : cents(targetA),
        targetB === null ? null : cents(targetB),
        balanceA === null ? null : cents(balanceA),
        balanceA === null ? 'Rateio inválido' : situationLabel(balanceA, personA, personB),
        expense.source === 'Fixa' ? monthDate(expense.startKey) : null,
      ]);
    });
  }

  if (sheet.rowCount === 4) sheet.addRow(['', '', 'Nenhuma despesa registrada']);
  const lastRow = sheet.rowCount;
  finishTable(sheet, 4, lastRow, 14);
  setNumberFormats(sheet, 5, lastRow, [4, 5, 6, 10, 11, 12], MONEY_FORMAT);
  setNumberFormats(sheet, 5, lastRow, [8, 9], PERCENT_FORMAT);
  setNumberFormats(sheet, 5, lastRow, [1, 14], MONTH_FORMAT);
  sheet.columns = [
    { width: 13 }, { width: 12 }, { width: 28 }, { width: 18 },
    { width: 18 }, { width: 16 }, { width: 21 }, { width: 13 },
    { width: 13 }, { width: 17 }, { width: 17 }, { width: 17 },
    { width: 29 }, { width: 15 },
  ];
}

function buildSettlementsSheet(workbook, state, personA, personB) {
  const sheet = workbook.addWorksheet('Acertos', {
    properties: { defaultRowHeight: 21 },
  });
  addTitle(
    sheet,
    'Acertos registrados',
    'Transferências efetivamente pagas entre as pessoas, separadas do cálculo das despesas.',
    8,
  );
  sheet.addRow([]);
  sheet.addRow([
    'Mês', 'Data', 'De', 'Para', 'Valor', 'Nota', 'Efeito no saldo', 'Direção registrada',
  ]);

  const months = [...state.months].sort((left, right) => left.key.localeCompare(right.key));
  for (const month of months) {
    const settlements = [...month.settlements].sort((left, right) => left.date.localeCompare(right.date));
    for (const settlement of settlements) {
      const from = settlement.direction === 'A_TO_B' ? personA : personB;
      const to = settlement.direction === 'A_TO_B' ? personB : personA;
      sheet.addRow([
        monthDate(month.key),
        calendarDate(settlement.date),
        from,
        to,
        cents(settlement.amount),
        settlement.note,
        cents(settlementEffect(settlement)),
        `${from} → ${to}`,
      ]);
    }
  }

  if (sheet.rowCount === 4) sheet.addRow(['', '', '', '', '', 'Nenhum acerto registrado']);
  const lastRow = sheet.rowCount;
  finishTable(sheet, 4, lastRow, 8);
  setNumberFormats(sheet, 5, lastRow, [5, 7], MONEY_FORMAT);
  setNumberFormats(sheet, 5, lastRow, [1], MONTH_FORMAT);
  setNumberFormats(sheet, 5, lastRow, [2], DATE_FORMAT);
  sheet.columns = [
    { width: 13 }, { width: 14 }, { width: 20 }, { width: 20 },
    { width: 17 }, { width: 34 }, { width: 18 }, { width: 28 },
  ];
}

function addSectionHeading(sheet, rowNumber, title, lastColumn) {
  sheet.mergeCells(rowNumber, 1, rowNumber, lastColumn);
  const cell = sheet.getCell(rowNumber, 1);
  cell.value = title;
  cell.font = { bold: true, color: { argb: palette.white }, size: 11 };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: palette.charcoal } };
  cell.alignment = { vertical: 'middle' };
  sheet.getRow(rowNumber).height = 26;
}

function buildConfigurationSheet(workbook, state, personA, personB) {
  const sheet = workbook.addWorksheet('Configuração', {
    properties: { defaultRowHeight: 21 },
  });
  addTitle(
    sheet,
    'Configuração usada no histórico',
    'Referência dos nomes, salários padrão, gastos padrão e despesas fixas no momento da exportação.',
    8,
  );

  addSectionHeading(sheet, 4, 'Pessoas e salários padrão', 8);
  sheet.addRow(['Pessoa', 'Nome', 'Salário padrão']);
  styleHeader(sheet.getRow(5));
  sheet.addRow(['Primeira pessoa', personA, cents(state.profile.defaultSalaryA)]);
  sheet.addRow(['Segunda pessoa', personB, cents(state.profile.defaultSalaryB)]);
  styleBody(sheet, 6, 7, 3);
  setNumberFormats(sheet, 6, 7, [3], MONEY_FORMAT);

  const presetSectionRow = 10;
  addSectionHeading(sheet, presetSectionRow, 'Gastos padrão', 8);
  sheet.getRow(presetSectionRow + 1).values = [
    'Despesa', `Usar para ${personA}`, `Valor padrão — ${personA}`,
    `Usar para ${personB}`, `Valor padrão — ${personB}`,
  ];
  styleHeader(sheet.getRow(presetSectionRow + 1));
  const presetStart = presetSectionRow + 2;
  for (const preset of state.expenseDefaults.presets) {
    sheet.addRow([
      preset.label,
      preset.forA ? 'Sim' : 'Não',
      cents(preset.defaultPaidA ?? 0),
      preset.forB ? 'Sim' : 'Não',
      cents(preset.defaultPaidB ?? 0),
    ]);
  }
  if (sheet.rowCount < presetStart) sheet.addRow(['Nenhum gasto padrão configurado']);
  const presetEnd = sheet.rowCount;
  styleBody(sheet, presetStart, presetEnd, 5);
  setNumberFormats(sheet, presetStart, presetEnd, [3, 5], MONEY_FORMAT);

  const fixedSectionRow = presetEnd + 3;
  addSectionHeading(sheet, fixedSectionRow, 'Despesas fixas', 8);
  sheet.getRow(fixedSectionRow + 1).values = [
    'Início', 'Despesa', `Pago — ${personA}`, `Pago — ${personB}`,
    'Total', 'Regra', `% ${personA}`, `% ${personB}`,
  ];
  styleHeader(sheet.getRow(fixedSectionRow + 1));
  const fixedStart = fixedSectionRow + 2;
  for (const expense of state.fixedExpenses) {
    const shareA = expense.splitMode === 'manual' ? expense.manualShareA / 10000 : null;
    sheet.addRow([
      monthDate(expense.startKey),
      expense.label,
      cents(expense.paidA),
      cents(expense.paidB),
      cents(expense.paidA + expense.paidB),
      expense.splitMode === 'manual' ? 'Percentual próprio' : 'Regra de cada mês',
      shareA,
      shareA === null ? null : 1 - shareA,
    ]);
  }
  if (sheet.rowCount < fixedStart) sheet.addRow(['', 'Nenhuma despesa fixa configurada']);
  const fixedEnd = sheet.rowCount;
  styleBody(sheet, fixedStart, fixedEnd, 8);
  setNumberFormats(sheet, fixedStart, fixedEnd, [3, 4, 5], MONEY_FORMAT);
  setNumberFormats(sheet, fixedStart, fixedEnd, [7, 8], PERCENT_FORMAT);
  setNumberFormats(sheet, fixedStart, fixedEnd, [1], MONTH_FORMAT);

  sheet.views = [{ state: 'frozen', ySplit: 4, activeCell: 'A5' }];
  sheet.columns = [
    { width: 18 }, { width: 28 }, { width: 21 }, { width: 21 },
    { width: 21 }, { width: 23 }, { width: 14 }, { width: 14 },
  ];
}

export async function createSpreadsheet(state) {
  const excelModule = await import('exceljs');
  const ExcelJS = excelModule.default ?? excelModule;
  const workbook = new ExcelJS.Workbook();
  const personA = personName(state.profile.personA, 'Pessoa 1');
  const personB = personName(state.profile.personB, 'Pessoa 2');
  const timeline = calculateTimeline(state.months, state.fixedExpenses);

  workbook.creator = 'Contas a Dois';
  workbook.title = 'Contas a Dois — histórico de despesas';
  workbook.subject = 'Resumo, despesas, acertos e configuração';
  workbook.company = 'Contas a Dois';
  workbook.created = new Date();
  workbook.modified = new Date();
  workbook.calcProperties.fullCalcOnLoad = true;

  buildSummarySheet(workbook, state, timeline, personA, personB);
  buildExpensesSheet(workbook, state, timeline, personA, personB);
  buildSettlementsSheet(workbook, state, personA, personB);
  buildConfigurationSheet(workbook, state, personA, personB);

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}
