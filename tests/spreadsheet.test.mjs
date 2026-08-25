import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { createSpreadsheet } from '../app/spreadsheet.mjs';

const state = {
  schemaVersion: 3,
  profile: {
    personA: 'Lucas',
    personB: 'Bia',
    defaultSalaryA: 300_000,
    defaultSalaryB: 100_000,
  },
  expenseDefaults: {
    modeA: 'itemized',
    modeB: 'itemized',
    presets: [{
      id: 'preset-food',
      label: 'Comida',
      forA: true,
      forB: true,
      defaultPaidA: 5_000,
      defaultPaidB: 2_500,
    }],
  },
  fixedExpenses: [{
    id: 'fixed-internet',
    label: 'Internet',
    paidA: 0,
    paidB: 10_000,
    splitMode: 'inherit',
    manualShareA: 5000,
    startKey: '2026-01',
  }],
  months: [
    {
      id: 'jan',
      key: '2026-01',
      salaryA: 300_000,
      salaryB: 100_000,
      splitMode: 'salary',
      manualShareA: 5000,
      expenses: [{
        id: 'rent',
        label: 'Aluguel',
        paidA: 10_000,
        paidB: 0,
        splitMode: 'inherit',
        manualShareA: 5000,
      }],
      settlements: [{
        id: 'settlement',
        date: '2026-01-20',
        direction: 'B_TO_A',
        amount: 2_000,
        note: 'Parcial',
      }],
    },
    {
      id: 'feb',
      key: '2026-02',
      salaryA: 300_000,
      salaryB: 100_000,
      splitMode: 'salary',
      manualShareA: 5000,
      expenses: [{
        id: 'food',
        label: 'Comida',
        paidA: 4_000,
        paidB: 6_000,
        splitMode: 'manual',
        manualShareA: 5000,
      }],
      settlements: [],
    },
  ],
};

test('gera planilha detalhada, formatada e com valores calculados', async () => {
  const bytes = await createSpreadsheet(state);
  assert.ok(bytes.byteLength > 10_000);
  assert.equal(String.fromCharCode(...bytes.slice(0, 2)), 'PK');

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);

  assert.deepEqual(
    workbook.worksheets.map((sheet) => sheet.name),
    ['Resumo mensal', 'Despesas', 'Acertos', 'Configuração'],
  );

  const summary = workbook.getWorksheet('Resumo mensal');
  assert.equal(summary.getCell('A1').value, 'Contas a Dois — resumo mensal');
  assert.equal(summary.getCell('G5').value, 200);
  assert.equal(summary.getCell('H5').value, 100);
  assert.equal(summary.getCell('I5').value, 100);
  assert.equal(summary.getCell('J5').value, 150);
  assert.equal(summary.getCell('L5').value, -50);
  assert.equal(summary.getCell('M5').value, -20);
  assert.equal(summary.getCell('N5').value, -70);
  assert.equal(summary.getCell('O5').value, 'Lucas deve a Bia');
  assert.equal(summary.getCell('P5').value, 70);
  assert.equal(summary.getCell('G5').numFmt, 'R$ #,##0.00;[Red]-R$ #,##0.00');
  assert.equal(summary.getCell('A4').fill.fgColor.argb, 'FF303030');
  assert.ok(summary.autoFilter);

  const expenses = workbook.getWorksheet('Despesas');
  const expenseNames = [];
  for (let row = 5; row <= expenses.rowCount; row += 1) {
    expenseNames.push(expenses.getCell(row, 3).value);
  }
  assert.deepEqual(expenseNames, ['Aluguel', 'Internet', 'Comida', 'Internet']);
  assert.equal(expenses.getCell('G7').value, 'Percentual próprio');
  assert.equal(expenses.getCell('H7').value, 0.5);

  const settlements = workbook.getWorksheet('Acertos');
  assert.equal(settlements.getCell('C5').value, 'Bia');
  assert.equal(settlements.getCell('D5').value, 'Lucas');
  assert.equal(settlements.getCell('E5').value, 20);
  assert.equal(settlements.getCell('G5').value, -20);

  const configuration = workbook.getWorksheet('Configuração');
  assert.equal(configuration.getCell('B6').value, 'Lucas');
  assert.equal(configuration.getCell('C6').value, 3000);
  assert.equal(configuration.getCell('A12').value, 'Comida');
  assert.equal(configuration.getCell('C12').value, 50);
});
