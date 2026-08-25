export type SpreadsheetState = {
  profile: {
    personA: string;
    personB: string;
    defaultSalaryA: number;
    defaultSalaryB: number;
  };
  months: Array<{
    key: string;
    salaryA: number;
    salaryB: number;
    splitMode: 'salary' | 'manual';
    manualShareA: number;
    expenses: Array<{
      id: string;
      label: string;
      paidA: number;
      paidB: number;
      splitMode: 'inherit' | 'manual';
      manualShareA: number;
      generalFor?: 'A' | 'B';
    }>;
    settlements: Array<{
      id: string;
      date: string;
      direction: 'A_TO_B' | 'B_TO_A';
      amount: number;
      note: string;
    }>;
  }>;
  fixedExpenses: Array<{
    id: string;
    label: string;
    paidA: number;
    paidB: number;
    splitMode: 'inherit' | 'manual';
    manualShareA: number;
    generalFor?: 'A' | 'B';
    startKey: string;
  }>;
  expenseDefaults: {
    modeA: 'itemized' | 'general';
    modeB: 'itemized' | 'general';
    presets: Array<{
      id: string;
      label: string;
      forA: boolean;
      forB: boolean;
      defaultPaidA?: number;
      defaultPaidB?: number;
    }>;
  };
};

export function createSpreadsheet(state: SpreadsheetState): Promise<Uint8Array>;
