'use client';

import type { ReactNode } from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  calculateTimeline,
  cloneMonth,
  parseBackup,
  parseLocalizedMoney,
  type CalculatedMonth,
} from './calculations.mjs';

type SplitMode = 'salary' | 'manual';
type SettlementDirection = 'A_TO_B' | 'B_TO_A';
type PersonKey = 'A' | 'B';
type ExpenseEntryMode = 'itemized' | 'general';
type ExpenseSort = 'original' | 'name' | 'total-desc' | 'total-asc';

type Expense = {
  id: string;
  label: string;
  paidA: number;
  paidB: number;
  splitMode: 'inherit' | 'manual';
  manualShareA: number;
  generalFor?: PersonKey;
};

type ExpensePreset = {
  id: string;
  label: string;
  forA: boolean;
  forB: boolean;
  defaultPaidA?: number;
  defaultPaidB?: number;
};

type ExpenseDefaults = {
  modeA: ExpenseEntryMode;
  modeB: ExpenseEntryMode;
  presets: ExpensePreset[];
};

type FixedExpense = Expense & {
  startKey: string;
};

type Settlement = {
  id: string;
  date: string;
  direction: SettlementDirection;
  amount: number;
  note: string;
};

type MonthRecord = {
  id: string;
  key: string;
  salaryA: number;
  salaryB: number;
  splitMode: SplitMode;
  manualShareA: number;
  expenses: Expense[];
  settlements: Settlement[];
};

type AppState = {
  schemaVersion: 3;
  profile: {
    personA: string;
    personB: string;
    defaultSalaryA: number;
    defaultSalaryB: number;
  };
  months: MonthRecord[];
  fixedExpenses: FixedExpense[];
  expenseDefaults: ExpenseDefaults;
};

type BulkDraft = {
  fromKey: string;
  toKey: string;
  changeSalaries: boolean;
  salaryA: number;
  salaryB: number;
  changeSplit: boolean;
  splitMode: SplitMode;
  manualShareA: number;
  changeExpense: boolean;
  expenseLabel: string;
  expensePaidA: number;
  expensePaidB: number;
  expenseSplitMode: 'inherit' | 'manual';
  expenseManualShareA: number;
};

type StorageState = 'ok' | 'unavailable' | 'corrupt';

const STORAGE_KEY = 'contas-a-dois:v1';
const PRIVACY_KEY = 'contas-a-dois:hide-sensitive';
const currency = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});

const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const currentMonthKey = () => new Date().toISOString().slice(0, 7);
const todayKey = () => new Date().toISOString().slice(0, 10);

const emptyExpenseDefaults = (): ExpenseDefaults => ({
  modeA: 'itemized',
  modeB: 'itemized',
  presets: [],
});

function makeExpense(label = '', generalFor?: PersonKey): Expense {
  return {
    id: uid(),
    label: generalFor ? 'Geral' : label,
    paidA: 0,
    paidB: 0,
    splitMode: 'inherit',
    manualShareA: 5000,
    ...(generalFor ? { generalFor } : {}),
  };
}

function addDefaultExpenseRows(month: MonthRecord, defaults: ExpenseDefaults): MonthRecord {
  const expenses = [...month.expenses];
  const existingLabels = new Set(
    expenses
      .filter((expense) => !expense.generalFor)
      .map((expense) => expense.label.trim().toLocaleLowerCase('pt-BR'))
      .filter(Boolean),
  );

  for (const preset of defaults.presets) {
    const shouldAdd =
      (defaults.modeA === 'itemized' && preset.forA) ||
      (defaults.modeB === 'itemized' && preset.forB);
    const normalized = preset.label.trim().toLocaleLowerCase('pt-BR');
    if (shouldAdd && normalized && !existingLabels.has(normalized)) {
      expenses.push({
        ...makeExpense(preset.label.trim()),
        paidA:
          defaults.modeA === 'itemized' && preset.forA ? (preset.defaultPaidA ?? 0) : 0,
        paidB:
          defaults.modeB === 'itemized' && preset.forB ? (preset.defaultPaidB ?? 0) : 0,
      });
      existingLabels.add(normalized);
    }
  }

  if (defaults.modeA === 'general' && !expenses.some((expense) => expense.generalFor === 'A')) {
    expenses.push(makeExpense('Geral', 'A'));
  }
  if (defaults.modeB === 'general' && !expenses.some((expense) => expense.generalFor === 'B')) {
    expenses.push(makeExpense('Geral', 'B'));
  }

  return { ...month, expenses };
}

function applyExpenseDefaults(
  state: AppState,
  defaults: ExpenseDefaults,
  applyToExisting: boolean,
): AppState {
  if (!applyToExisting) return { ...state, expenseDefaults: defaults };

  const generalPeople = (['A', 'B'] as const).filter(
    (person) => defaults[`mode${person}`] === 'general',
  );
  const originalFixed = state.fixedExpenses;
  const months = state.months.map((month) => {
    let expenses = month.expenses.map((expense) => ({ ...expense }));

    for (const person of generalPeople) {
      const paidField = `paid${person}` as 'paidA' | 'paidB';
      const existingGeneral = expenses.filter((expense) => expense.generalFor === person);
      const generalTotal =
        expenses
          .filter((expense) => expense.generalFor === person || expense.splitMode !== 'manual')
          .reduce((sum, expense) => sum + expense[paidField], 0) +
        originalFixed
          .filter((expense) => expense.startKey <= month.key && expense.splitMode !== 'manual')
          .reduce((sum, expense) => sum + expense[paidField], 0);
      const firstGeneral = existingGeneral[0];

      expenses = expenses
        .filter((expense, index, source) => {
          if (expense.generalFor !== person) return true;
          return source.findIndex((candidate) => candidate.generalFor === person) === index;
        })
        .map((expense) =>
          expense.generalFor === person || expense.splitMode !== 'manual'
            ? { ...expense, [paidField]: 0 }
            : expense,
        );

      const generalIndex = expenses.findIndex((expense) => expense.generalFor === person);
      if (generalIndex >= 0) {
        expenses[generalIndex] = {
          ...expenses[generalIndex],
          label: 'Geral',
          splitMode: 'inherit',
          manualShareA: 5000,
          [paidField]: generalTotal,
        };
      } else {
        const generalExpense = firstGeneral ?? makeExpense('Geral', person);
        expenses.push({
          ...generalExpense,
          label: 'Geral',
          splitMode: 'inherit',
          manualShareA: 5000,
          [paidField]: generalTotal,
        });
      }
    }

    return addDefaultExpenseRows({ ...month, expenses }, defaults);
  });

  const fixedExpenses = state.fixedExpenses.map((expense) => ({
    ...expense,
    ...(defaults.modeA === 'general' && expense.splitMode !== 'manual' ? { paidA: 0 } : {}),
    ...(defaults.modeB === 'general' && expense.splitMode !== 'manual' ? { paidB: 0 } : {}),
  }));

  return { ...state, schemaVersion: 3, expenseDefaults: defaults, months, fixedExpenses };
}

function makeBlankMonth(
  key: string,
  profile: AppState['profile'],
  expenseDefaults: ExpenseDefaults,
  id = uid(),
): MonthRecord {
  return addDefaultExpenseRows({
    id,
    key,
    salaryA: profile.defaultSalaryA,
    salaryB: profile.defaultSalaryB,
    splitMode: 'salary',
    manualShareA: 5000,
    expenses: [],
    settlements: [],
  }, expenseDefaults);
}

function createInitialState(): AppState {
  const year = currentMonthKey().slice(0, 4);
  const profile = {
    personA: 'Pessoa 1',
    personB: 'Pessoa 2',
    defaultSalaryA: 0,
    defaultSalaryB: 0,
  };
  const expenseDefaults = emptyExpenseDefaults();
  return {
    schemaVersion: 3,
    profile,
    fixedExpenses: [],
    expenseDefaults,
    months: Array.from({ length: 12 }, (_, index) => {
      const key = year + '-' + String(index + 1).padStart(2, '0');
      return makeBlankMonth(key, profile, expenseDefaults, 'month-' + key);
    }),
  };
}

function isPristineSingleMonth(state: AppState) {
  const month = state.months[0];
  return (
    state.months.length === 1 &&
    state.profile.personA === 'Pessoa 1' &&
    state.profile.personB === 'Pessoa 2' &&
    state.profile.defaultSalaryA === 0 &&
    state.profile.defaultSalaryB === 0 &&
    month.key === currentMonthKey() &&
    month.salaryA === 0 &&
    month.salaryB === 0 &&
    month.splitMode === 'salary' &&
    month.manualShareA === 5000 &&
    month.expenses.length === 0 &&
    month.settlements.length === 0 &&
    state.fixedExpenses.length === 0 &&
    state.expenseDefaults.presets.length === 0 &&
    state.expenseDefaults.modeA === 'itemized' &&
    state.expenseDefaults.modeB === 'itemized'
  );
}

function formatMonth(key: string) {
  const [year, month] = key.split('-').map(Number);
  const value = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric',
  }).format(new Date(year, month - 1, 2, 12));
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatMonthName(key: string) {
  const [year, month] = key.split('-').map(Number);
  const value = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
  }).format(new Date(year, month - 1, 2, 12));
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function shiftMonth(key: string, offset: number) {
  const [year, month] = key.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1 + offset, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
}

function nextAvailableMonth(key: string, months: MonthRecord[]) {
  let candidate = shiftMonth(key, 1);
  const used = new Set(months.map((month) => month.key));
  while (used.has(candidate)) candidate = shiftMonth(candidate, 1);
  return candidate;
}

function money(cents: number) {
  return currency.format(cents / 100);
}

function percent(value: number) {
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value * 100);
}

function nameOr(value: string, fallback: string) {
  return value.trim() || fallback;
}

function downloadText(content: string, filename: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadFile(content: BlobPart, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function balanceLabel(balance: number, personA: string, personB: string) {
  if (balance > 0) return `${personB} deve a ${personA}`;
  if (balance < 0) return `${personA} deve a ${personB}`;
  return 'Quitado';
}

function MoneyInput({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  disabled?: boolean;
}) {
  const formatValue = (cents: number) =>
    cents === 0
      ? ''
      : new Intl.NumberFormat('pt-BR', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(cents / 100);
  const [text, setText] = useState(() => formatValue(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setText(formatValue(value));
  }, [value, focused]);

  return (
    <label className="money-field">
      <span className="field-label">{label}</span>
      <span className="money-control">
        <span aria-hidden="true">R$</span>
        <input
          aria-label={label}
          disabled={disabled}
          inputMode="decimal"
          placeholder="—"
          value={text}
          onBlur={() => {
            setFocused(false);
            setText(formatValue(value));
          }}
          onChange={(event) => {
            setText(event.target.value);
            onChange(parseLocalizedMoney(event.target.value));
          }}
          onFocus={() => setFocused(true)}
        />
      </span>
    </label>
  );
}

function PercentInput({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
  disabled?: boolean;
}) {
  const show = (basisPoints: number) =>
    new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(basisPoints / 100);
  const [text, setText] = useState(() => show(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setText(show(value));
  }, [value, focused]);

  return (
    <label className="percent-field">
      <span className="field-label">{label}</span>
      <span className="percent-control">
        <input
          aria-label={label}
          disabled={disabled}
          inputMode="decimal"
          value={text}
          onBlur={() => {
            setFocused(false);
            setText(show(value));
          }}
          onChange={(event) => {
            const raw = event.target.value;
            setText(raw);
            const parsed = Number(raw.replace(',', '.'));
            if (Number.isFinite(parsed)) {
              onChange(Math.round(Math.min(100, Math.max(0, parsed)) * 100));
            }
          }}
          onFocus={() => setFocused(true)}
        />
        <span aria-hidden="true">%</span>
      </span>
    </label>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) onClose();
      }}
    >
      <section aria-labelledby={titleId} aria-modal="true" className="modal" role="dialog">
        <div className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <button aria-label="Fechar" className="icon-button" onClick={onClose} type="button">
            ×
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

export default function Home() {
  const [state, setState] = useState<AppState>(() => createInitialState());
  const [selectedKey, setSelectedKey] = useState(() => currentMonthKey());
  const [hydrated, setHydrated] = useState(false);
  const [storageState, setStorageState] = useState<StorageState>('ok');
  const [corruptRaw, setCorruptRaw] = useState('');
  const [toast, setToast] = useState('');
  const [sensitiveHidden, setSensitiveHidden] = useState(false);
  const [expenseSort, setExpenseSort] = useState<ExpenseSort>('original');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [monthModalOpen, setMonthModalOpen] = useState(false);
  const [newMonthKey, setNewMonthKey] = useState(() => shiftMonth(currentMonthKey(), 1));
  const [copyPrevious, setCopyPrevious] = useState(true);
  const [settlementOpen, setSettlementOpen] = useState(false);
  const [editingSettlementId, setEditingSettlementId] = useState<string | null>(null);
  const [settlementDraft, setSettlementDraft] = useState<Omit<Settlement, 'id'>>({
    date: todayKey(),
    direction: 'B_TO_A',
    amount: 0,
    note: '',
  });
  const [bulkOpen, setBulkOpen] = useState(false);
  const [expenseDefaultsOpen, setExpenseDefaultsOpen] = useState(false);
  const [expenseDefaultsDraft, setExpenseDefaultsDraft] = useState<ExpenseDefaults>(() =>
    emptyExpenseDefaults(),
  );
  const [fixedExpensesDraft, setFixedExpensesDraft] = useState<FixedExpense[]>([]);
  const [newPresetLabel, setNewPresetLabel] = useState('');
  const [applyDefaultsExisting, setApplyDefaultsExisting] = useState(true);
  const [bulkDraft, setBulkDraft] = useState<BulkDraft>(() => ({
    fromKey: currentMonthKey(),
    toKey: currentMonthKey(),
    changeSalaries: true,
    salaryA: 0,
    salaryB: 0,
    changeSplit: false,
    splitMode: 'salary',
    manualShareA: 5000,
    changeExpense: false,
    expenseLabel: '',
    expensePaidA: 0,
    expensePaidB: 0,
    expenseSplitMode: 'inherit',
    expenseManualShareA: 5000,
  }));
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = parseBackup<AppState>(raw);
        const normalized = isPristineSingleMonth(parsed) ? createInitialState() : parsed;
        setState(normalized);
        const preferred =
          normalized.months.find((month) => month.key === currentMonthKey()) ??
          [...normalized.months].sort((a, b) => a.key.localeCompare(b.key)).at(-1);
        if (preferred) setSelectedKey(preferred.key);
      }
    } catch {
      try {
        setCorruptRaw(window.localStorage.getItem(STORAGE_KEY) ?? '');
        setStorageState('corrupt');
      } catch {
        setStorageState('unavailable');
      }
    } finally {
      setHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!hydrated || storageState !== 'ok') return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      setStorageState('unavailable');
    }
  }, [state, hydrated, storageState]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    try {
      setSensitiveHidden(window.localStorage.getItem(PRIVACY_KEY) === 'true');
    } catch {
      // The privacy toggle still works for the current session without storage.
    }
  }, []);

  const sortedMonths = useMemo(
    () => [...state.months].sort((a, b) => a.key.localeCompare(b.key)),
    [state.months],
  );
  const displayMonths = useMemo(() => [...sortedMonths].reverse(), [sortedMonths]);
  const monthGroups = useMemo(
    () => displayMonths.reduce<Array<{ year: string; months: MonthRecord[] }>>((groups, month) => {
      const year = month.key.slice(0, 4);
      const lastGroup = groups.at(-1);
      if (lastGroup?.year === year) lastGroup.months.push(month);
      else groups.push({ year, months: [month] });
      return groups;
    }, []),
    [displayMonths],
  );
  const timeline = useMemo(
    () => calculateTimeline(state.months as unknown[], state.fixedExpenses) as CalculatedMonth[],
    [state.months, state.fixedExpenses],
  );

  useEffect(() => {
    if (!state.months.some((month) => month.key === selectedKey)) {
      setSelectedKey(sortedMonths.at(-1)?.key ?? currentMonthKey());
    }
  }, [selectedKey, sortedMonths, state.months]);

  const selectedMonth =
    state.months.find((month) => month.key === selectedKey) ?? sortedMonths[0];
  const selectedCalc =
    timeline.find((calculation) => calculation.key === selectedMonth?.key) ?? timeline[0];

  const personA = nameOr(state.profile.personA, 'Pessoa 1');
  const personB = nameOr(state.profile.personB, 'Pessoa 2');
  const privateMoney = (value: number) => sensitiveHidden ? '••••' : money(value);
  const privatePercent = (value: number) => sensitiveHidden ? '••••' : `${percent(value)}%`;
  const activeFixedExpenses = state.fixedExpenses.filter(
    (expense) => expense.startKey <= (selectedMonth?.key ?? ''),
  );
  const visibleExpenses = [
    ...(selectedMonth?.expenses ?? []).map((expense) => ({ ...expense, fixed: false as const })),
    ...activeFixedExpenses.map((expense) => ({ ...expense, fixed: true as const })),
  ].sort((left, right) => {
    if (expenseSort === 'original') return 0;
    if (expenseSort === 'name') {
      return left.label.localeCompare(right.label, 'pt-BR', { sensitivity: 'base' });
    }
    const difference = (left.paidA + left.paidB) - (right.paidA + right.paidB);
    if (difference !== 0) return expenseSort === 'total-desc' ? -difference : difference;
    return left.label.localeCompare(right.label, 'pt-BR', { sensitivity: 'base' });
  });
  const distinctExpenseLabels = Array.from(
    new Set(
      state.months.flatMap((month) => month.expenses)
        .map((expense) => expense.label.trim())
        .filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

  const updateMonth = (patch: Partial<MonthRecord>) => {
    if (!selectedMonth) return;
    setState((current) => ({
      ...current,
      months: current.months.map((month) =>
        month.id === selectedMonth.id ? { ...month, ...patch } : month,
      ),
    }));
  };

  const updateDefaultSalary = (
    field: 'defaultSalaryA' | 'defaultSalaryB',
    monthField: 'salaryA' | 'salaryB',
    value: number,
  ) => {
    setState((current) => {
      const previous = current.profile[field];
      return {
        ...current,
        profile: { ...current.profile, [field]: value },
        months: current.months.map((month) =>
          month.expenses.length === 0 &&
          month.settlements.length === 0 &&
          month[monthField] === previous
            ? { ...month, [monthField]: value }
            : month,
        ),
      };
    });
  };

  const updateExpense = (id: string, patch: Partial<Expense>) => {
    if (!selectedMonth) return;
    updateMonth({
      expenses: selectedMonth.expenses.map((expense) =>
        expense.id === id ? { ...expense, ...patch } : expense,
      ),
    });
  };

  const addExpense = () => {
    if (!selectedMonth) return;
    const expense = makeExpense();
    updateMonth({
      expenses: [...selectedMonth.expenses, expense],
    });
  };

  const openExpenseDefaults = () => {
    setExpenseDefaultsDraft({
      ...state.expenseDefaults,
      presets: state.expenseDefaults.presets.map((preset) => ({ ...preset })),
    });
    setFixedExpensesDraft(state.fixedExpenses.map((expense) => ({ ...expense })));
    setNewPresetLabel('');
    setApplyDefaultsExisting(true);
    setExpenseDefaultsOpen(true);
  };

  const addExpensePreset = () => {
    const label = newPresetLabel.trim();
    if (!label) return;
    if (
      expenseDefaultsDraft.presets.some(
        (preset) => preset.label.trim().toLocaleLowerCase('pt-BR') === label.toLocaleLowerCase('pt-BR'),
      )
    ) {
      setToast('Esse gasto padrão já existe.');
      return;
    }
    setExpenseDefaultsDraft((current) => ({
      ...current,
      presets: [
        ...current.presets,
        { id: uid(), label, forA: true, forB: false, defaultPaidA: 0, defaultPaidB: 0 },
      ],
    }));
    setNewPresetLabel('');
  };

  const addFixedExpenseDraft = () => {
    setFixedExpensesDraft((current) => [
      ...current,
      { ...makeExpense(), startKey: selectedMonth?.key ?? currentMonthKey() },
    ]);
  };

  const updateFixedExpenseDraft = (id: string, patch: Partial<FixedExpense>) => {
    setFixedExpensesDraft((current) =>
      current.map((expense) => (expense.id === id ? { ...expense, ...patch } : expense)),
    );
  };

  const saveExpenseDefaults = () => {
    const cleaned: ExpenseDefaults = {
      ...expenseDefaultsDraft,
      presets: expenseDefaultsDraft.presets
        .map((preset) => ({ ...preset, label: preset.label.trim() }))
        .filter((preset) => preset.label),
    };
    const cleanedFixed = fixedExpensesDraft.map((expense) => ({
      ...expense,
      label: expense.label.trim(),
    }));
    if (cleanedFixed.some((expense) => !expense.label)) {
      setToast('Dê um nome para cada despesa fixa.');
      return;
    }
    if (cleanedFixed.some((expense) => !/^\d{4}-(0[1-9]|1[0-2])$/.test(expense.startKey))) {
      setToast('Escolha o mês inicial de cada despesa fixa.');
      return;
    }
    if (
      !applyDefaultsExisting &&
      ((cleaned.modeA === 'general' &&
        cleanedFixed.some((expense) => expense.splitMode !== 'manual' && expense.paidA > 0)) ||
        (cleaned.modeB === 'general' &&
          cleanedFixed.some((expense) => expense.splitMode !== 'manual' && expense.paidB > 0)))
    ) {
      setToast('Aplique aos meses existentes para consolidar também as despesas fixas.');
      return;
    }
    const willConsolidate =
      applyDefaultsExisting && (cleaned.modeA === 'general' || cleaned.modeB === 'general');
    const willApplyDefaultValues =
      applyDefaultsExisting &&
      cleaned.presets.some(
        (preset) =>
          (cleaned.modeA === 'itemized' && preset.forA && (preset.defaultPaidA ?? 0) > 0) ||
          (cleaned.modeB === 'itemized' && preset.forB && (preset.defaultPaidB ?? 0) > 0),
      );
    if (
      (willConsolidate || willApplyDefaultValues) &&
      !window.confirm(
        willApplyDefaultValues
          ? 'Aplicar também os valores padrão nas linhas que ainda não existem nos meses anteriores? Isso pode alterar os totais desses meses.'
          : 'Consolidar os valores já lançados nas linhas “Geral”? Totais e saldos serão preservados; despesas com rateio próprio continuarão separadas.',
      )
    ) return;

    setState((current) =>
      applyExpenseDefaults(
        { ...current, fixedExpenses: cleanedFixed },
        cleaned,
        applyDefaultsExisting,
      ),
    );
    setExpenseDefaultsOpen(false);
    setToast(
      applyDefaultsExisting
        ? 'Padrões aplicados aos meses existentes.'
        : 'Padrões salvos para os próximos meses.',
    );
  };

  const removeExpense = (expense: Expense) => {
    if (!window.confirm(`Excluir a despesa “${expense.label || 'Sem descrição'}”?`)) return;
    updateMonth({
      expenses: selectedMonth.expenses.filter((item) => item.id !== expense.id),
    });
  };

  const openNewMonth = () => {
    const latest = sortedMonths.at(-1)?.key ?? currentMonthKey();
    setNewMonthKey(nextAvailableMonth(latest, state.months));
    setCopyPrevious(state.months.length > 0);
    setMonthModalOpen(true);
  };

  const createMonth = () => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(newMonthKey)) {
      setToast('Escolha um mês válido.');
      return;
    }
    if (state.months.some((month) => month.key === newMonthKey)) {
      setToast('Esse mês já existe.');
      return;
    }

    const previous = [...state.months]
      .filter((month) => month.key < newMonthKey)
      .sort((a, b) => a.key.localeCompare(b.key))
      .at(-1);

    const month =
      copyPrevious && previous
        ? (cloneMonth(previous, newMonthKey, uid) as MonthRecord)
        : makeBlankMonth(newMonthKey, state.profile, state.expenseDefaults);

    setState((current) => ({ ...current, months: [...current.months, month] }));
    setSelectedKey(newMonthKey);
    setMonthModalOpen(false);
    setToast('Mês criado.');
  };

  const duplicateSelectedMonth = () => {
    if (!selectedMonth) return;
    const key = nextAvailableMonth(selectedMonth.key, state.months);
    const month = cloneMonth(selectedMonth, key, uid) as MonthRecord;
    setState((current) => ({ ...current, months: [...current.months, month] }));
    setSelectedKey(key);
    setToast('Mês duplicado sem copiar acertos.');
  };

  const deleteMonth = (target: MonthRecord) => {
    const hasData =
      target.expenses.length > 0 ||
      target.settlements.length > 0 ||
      target.salaryA !== state.profile.defaultSalaryA ||
      target.salaryB !== state.profile.defaultSalaryB ||
      target.splitMode !== 'salary';
    if (
      hasData &&
      !window.confirm(
        'Fechar ' + formatMonth(target.key) + ' e apagar os dados registrados nesse mês?',
      )
    ) return;

    const remaining = state.months.filter((month) => month.id !== target.id);
    if (remaining.length === 0) {
      const fresh = makeBlankMonth(currentMonthKey(), state.profile, state.expenseDefaults);
      setState((current) => ({ ...current, months: [fresh] }));
      setSelectedKey(fresh.key);
    } else {
      setState((current) => ({ ...current, months: remaining }));
      if (target.key === selectedKey) {
        const ordered = [...remaining].sort((a, b) => a.key.localeCompare(b.key));
        const next = ordered.find((month) => month.key > target.key) ?? ordered.at(-1);
        if (next) setSelectedKey(next.key);
      }
    }
    setToast('Mês fechado.');
  };

  const deleteSelectedMonth = () => {
    if (selectedMonth) deleteMonth(selectedMonth);
  };

  const openSettlement = (settlement?: Settlement) => {
    if (settlement) {
      setEditingSettlementId(settlement.id);
      setSettlementDraft({
        date: settlement.date,
        direction: settlement.direction,
        amount: settlement.amount,
        note: settlement.note,
      });
    } else {
      const balance = selectedCalc?.cumulative ?? 0;
      setEditingSettlementId(null);
      setSettlementDraft({
        date: todayKey(),
        direction: balance < 0 ? 'A_TO_B' : 'B_TO_A',
        amount: Math.abs(balance),
        note: '',
      });
    }
    setSettlementOpen(true);
  };

  const saveSettlement = () => {
    if (!selectedMonth || settlementDraft.amount <= 0) {
      setToast('Informe um valor maior que zero.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(settlementDraft.date)) {
      setToast('Informe uma data válida.');
      return;
    }

    const next: Settlement = {
      id: editingSettlementId ?? uid(),
      ...settlementDraft,
    };
    updateMonth({
      settlements: editingSettlementId
        ? selectedMonth.settlements.map((item) =>
            item.id === editingSettlementId ? next : item,
          )
        : [...selectedMonth.settlements, next],
    });
    setSettlementOpen(false);
    setToast(editingSettlementId ? 'Acerto atualizado.' : 'Acerto registrado.');
  };

  const deleteSettlement = (settlement: Settlement) => {
    if (!window.confirm('Excluir este acerto registrado?')) return;
    updateMonth({
      settlements: selectedMonth.settlements.filter((item) => item.id !== settlement.id),
    });
    setToast('Acerto excluído.');
  };

  const openBulkEditor = () => {
    if (!selectedMonth) return;
    setBulkDraft({
      fromKey: sortedMonths[0]?.key ?? selectedMonth.key,
      toKey: sortedMonths.at(-1)?.key ?? selectedMonth.key,
      changeSalaries: true,
      salaryA: selectedMonth.salaryA,
      salaryB: selectedMonth.salaryB,
      changeSplit: false,
      splitMode: selectedMonth.splitMode,
      manualShareA: selectedMonth.manualShareA,
      changeExpense: false,
      expenseLabel: distinctExpenseLabels[0] ?? '',
      expensePaidA: 0,
      expensePaidB: 0,
      expenseSplitMode: 'inherit',
      expenseManualShareA: 5000,
    });
    setBulkOpen(true);
  };

  const applyBulkChanges = () => {
    if (bulkDraft.fromKey > bulkDraft.toKey) {
      setToast('O primeiro mês precisa vir antes do último.');
      return;
    }
    if (!bulkDraft.changeSalaries && !bulkDraft.changeSplit && !bulkDraft.changeExpense) {
      setToast('Marque pelo menos uma alteração.');
      return;
    }
    if (bulkDraft.changeExpense && !bulkDraft.expenseLabel) {
      setToast('Escolha uma despesa para alterar.');
      return;
    }

    const targets = state.months.filter(
      (month) => month.key >= bulkDraft.fromKey && month.key <= bulkDraft.toKey,
    );
    if (targets.length === 0) {
      setToast('Nenhum mês nesse intervalo.');
      return;
    }
    if (!window.confirm(`Aplicar as alterações em ${targets.length} ${targets.length === 1 ? 'mês' : 'meses'}?`)) return;

    const normalizedLabel = bulkDraft.expenseLabel.trim().toLocaleLowerCase('pt-BR');
    setState((current) => ({
      ...current,
      months: current.months.map((month) => {
        if (month.key < bulkDraft.fromKey || month.key > bulkDraft.toKey) return month;
        const expenses = bulkDraft.changeExpense
          ? month.expenses.map((expense) =>
              expense.label.trim().toLocaleLowerCase('pt-BR') === normalizedLabel
                ? {
                    ...expense,
                    paidA: bulkDraft.expensePaidA,
                    paidB: bulkDraft.expensePaidB,
                    splitMode: bulkDraft.expenseSplitMode,
                    manualShareA: bulkDraft.expenseManualShareA,
                  }
                : expense,
            )
          : month.expenses;
        return {
          ...month,
          ...(bulkDraft.changeSalaries
            ? { salaryA: bulkDraft.salaryA, salaryB: bulkDraft.salaryB }
            : {}),
          ...(bulkDraft.changeSplit
            ? { splitMode: bulkDraft.splitMode, manualShareA: bulkDraft.manualShareA }
            : {}),
          expenses,
        };
      }),
    }));
    setBulkOpen(false);
    setToast(`${targets.length} ${targets.length === 1 ? 'mês atualizado' : 'meses atualizados'}.`);
  };

  const exportBackup = () => {
    downloadText(
      JSON.stringify(state, null, 2),
      `contas-a-dois-${todayKey()}.json`,
    );
    setToast('Backup exportado.');
  };

  const exportSpreadsheet = async () => {
    setToast('Preparando planilha…');
    try {
      const { createSpreadsheet } = await import('./spreadsheet.mjs');
      const bytes = await createSpreadsheet(state);
      const spreadsheetData = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(spreadsheetData).set(bytes);
      downloadFile(
        spreadsheetData,
        `contas-a-dois-${todayKey()}.xlsx`,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      setToast('Planilha exportada.');
    } catch {
      setToast('Não foi possível gerar a planilha. Tente novamente.');
    }
  };

  const importBackup = async (file: File) => {
    if (file.size > 5_000_000) {
      setToast('O arquivo é grande demais.');
      return;
    }
    try {
      const parsed = parseBackup<AppState>(await file.text());
      if (!window.confirm('Substituir todos os dados atuais por este backup?')) return;
      setState(parsed);
      const preferred =
        parsed.months.find((month) => month.key === currentMonthKey()) ??
        [...parsed.months].sort((a, b) => a.key.localeCompare(b.key)).at(-1);
      if (preferred) setSelectedKey(preferred.key);
      setCorruptRaw('');
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
        setStorageState('ok');
      } catch {
        setStorageState('unavailable');
      }
      setToast('Backup importado.');
      setSettingsOpen(false);
    } catch {
      setToast('Backup inválido. Nada foi alterado.');
    } finally {
      if (importRef.current) importRef.current.value = '';
    }
  };

  const clearAll = () => {
    if (!window.confirm('Apagar todos os meses, despesas fixas, despesas mensais e acertos deste navegador?')) return;
    const fresh = createInitialState();
    setState(fresh);
    setSelectedKey(fresh.months[0].key);
    setCorruptRaw('');
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
      setStorageState('ok');
    } catch {
      setStorageState('unavailable');
    }
    setSettingsOpen(false);
    setToast('Dados apagados.');
  };

  const recoverStorage = () => {
    const message =
      storageState === 'corrupt'
        ? 'Descartar os dados locais com erro e salvar o estado atual?'
        : 'Tentar salvar o estado atual neste navegador?';
    if (!window.confirm(message)) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      setCorruptRaw('');
      setStorageState('ok');
      setToast('Armazenamento local ativado.');
    } catch {
      setStorageState('unavailable');
      setToast('O navegador continua bloqueando o armazenamento.');
    }
  };

  const toggleSensitiveValues = () => {
    setSensitiveHidden((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(PRIVACY_KEY, String(next));
      } catch {
        // Keep the preference for this session when storage is unavailable.
      }
      return next;
    });
  };

  if (!selectedMonth || !selectedCalc) return null;

  const cumulative = selectedCalc.cumulative;
  const cumulativeAmount = Math.abs(cumulative);
  const monthlyBalance = selectedCalc.monthBalance;
  const salaryMatchesDefaults =
    selectedMonth.salaryA === state.profile.defaultSalaryA &&
    selectedMonth.salaryB === state.profile.defaultSalaryB;

  return (
    <main className={`site ${sensitiveHidden ? 'sensitive-hidden' : ''}`}>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand" aria-label="Contas a Dois">
            <span className="brand-mark" aria-hidden="true">2</span>
            <strong>Contas a Dois</strong>
          </div>
          <div className="top-actions">
            <span className={`storage-chip ${storageState !== 'ok' ? 'storage-chip--warning' : ''}`}>
              <span aria-hidden="true" />
              {storageState === 'ok' ? 'Somente neste navegador' : 'Sem autosave'}
            </span>
            <button
              aria-label={sensitiveHidden ? 'Mostrar valores' : 'Ocultar valores'}
              aria-pressed={sensitiveHidden}
              className="button button--secondary privacy-button"
              onClick={toggleSensitiveValues}
              title={sensitiveHidden ? 'Mostrar valores' : 'Ocultar valores'}
              type="button"
            >
              {sensitiveHidden ? 'Mostrar valores' : 'Ocultar valores'}
            </button>
            <span
              aria-describedby="share-future-note"
              className="disabled-tooltip"
              data-tooltip="Em breve: compartilhamento ainda não disponível"
              tabIndex={0}
            >
              <button
                aria-label="Compartilhar link — disponível futuramente"
                className="button button--secondary share-button"
                disabled
                title="Implementação futura"
                type="button"
              >
                Compartilhar
              </button>
              <span className="sr-only" id="share-future-note">
                O compartilhamento será adicionado em uma versão futura.
              </span>
            </span>
            <button className="button button--secondary settings-button" onClick={() => setSettingsOpen(true)} type="button">
              Configurações
            </button>
          </div>
        </div>
      </header>

      {storageState !== 'ok' && (
        <section className="storage-warning" role="alert">
          <div>
            <strong>
              {storageState === 'corrupt'
                ? 'Os dados locais não puderam ser lidos.'
                : 'O navegador bloqueou o armazenamento local.'}
            </strong>
            <p>As mudanças desta sessão não serão salvas até você resolver isso.</p>
          </div>
          <div className="warning-actions">
            {corruptRaw && (
              <button
                className="text-button"
                onClick={() =>
                  downloadText(corruptRaw, 'contas-a-dois-dados-originais.txt', 'text/plain')
                }
                type="button"
              >
                Baixar original
              </button>
            )}
            <button className="button button--dark button--small" onClick={recoverStorage} type="button">
              {storageState === 'corrupt' ? 'Descartar original' : 'Tentar novamente'}
            </button>
          </div>
        </section>
      )}

      <div className="app-shell">
        <aside className="month-sidebar">
          <div className="sidebar-heading">
            <span>Meses</span>
            <button aria-label="Criar mês" className="icon-button icon-button--dark" onClick={openNewMonth} type="button">
              +
            </button>
          </div>
          <nav aria-label="Histórico mensal" className="month-list">
            {displayMonths.map((month, index) => {
              const calculation = timeline.find((item) => item.key === month.key);
              const year = month.key.slice(0, 4);
              const previousYear = displayMonths[index - 1]?.key.slice(0, 4);
              return (
                <div key={month.id}>
                  {year !== previousYear && <div className="month-year">{year}</div>}
                  <div
                    className={'month-row ' + (month.key === selectedKey ? 'month-row--active' : '')}
                  >
                    <button
                      aria-current={month.key === selectedKey ? 'page' : undefined}
                      className="month-item"
                      onClick={() => setSelectedKey(month.key)}
                      type="button"
                    >
                      <span>{formatMonthName(month.key)}</span>
                      <small>{calculation?.total ? privateMoney(calculation.total) : '—'}</small>
                    </button>
                    <button
                      aria-label={'Fechar ' + formatMonth(month.key)}
                      className="month-close"
                      onClick={() => deleteMonth(month)}
                      title="Fechar mês"
                      type="button"
                    >
                      ×
                    </button>
                  </div>
                </div>
              );
            })}
          </nav>
          <div className="local-note">
            <strong>Dados locais</strong>
            <p>Exporte um backup antes de limpar o navegador ou trocar de dispositivo.</p>
          </div>
        </aside>

        <section className="workspace">
          <div className="mobile-month-bar">
            <label>
              <span className="sr-only">Mês selecionado</span>
              <select value={selectedKey} onChange={(event) => setSelectedKey(event.target.value)}>
                {monthGroups.map((group) => (
                  <optgroup key={group.year} label={group.year}>
                    {group.months.map((month) => (
                      <option key={month.id} value={month.key}>{formatMonthName(month.key)}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <button aria-label="Criar mês" className="icon-button icon-button--dark" onClick={openNewMonth} type="button">+</button>
            <button aria-label={'Fechar ' + formatMonth(selectedMonth.key)} className="icon-button" onClick={() => deleteMonth(selectedMonth)} type="button">×</button>
          </div>

          <div className="workspace-heading">
            <h1>{formatMonth(selectedMonth.key)}</h1>
            <div className="workspace-actions">
              <button className="button button--secondary" onClick={openBulkEditor} type="button">
                Editar em massa
              </button>
              <button className="button button--secondary" onClick={duplicateSelectedMonth} type="button">
                Duplicar mês
              </button>
            </div>
          </div>

          <section className="summary-grid" aria-label="Resumo do mês">
            <article className="balance-card">
              <p>Saldo até este mês</p>
              <strong>{selectedCalc.valid ? privateMoney(cumulativeAmount) : '—'}</strong>
              <span>
                {selectedCalc.valid
                  ? balanceLabel(cumulative, personA, personB)
                  : 'Defina o rateio deste mês'}
              </span>
            </article>
            <article className="total-card">
              <p>Total do mês</p>
              <strong>{selectedCalc.total > 0 ? privateMoney(selectedCalc.total) : '—'}</strong>
              <span>
                {visibleExpenses.length > 0
                  ? `${visibleExpenses.length} ${visibleExpenses.length === 1 ? 'despesa' : 'despesas'}`
                  : 'Nenhuma despesa'}
              </span>
            </article>
          </section>

          <section className="panel split-panel">
            <div className="panel-heading panel-heading--split">
              <div>
                <h2>Rateio deste mês</h2>
                <p>Alterações aqui não mudam os outros meses.</p>
              </div>
              <div className="segmented" aria-label="Modo de rateio">
                <button
                  aria-pressed={selectedMonth.splitMode === 'salary'}
                  className={selectedMonth.splitMode === 'salary' ? 'active' : ''}
                  onClick={() => updateMonth({ splitMode: 'salary' })}
                  type="button"
                >
                  Por salário
                </button>
                <button
                  aria-pressed={selectedMonth.splitMode === 'manual'}
                  className={selectedMonth.splitMode === 'manual' ? 'active' : ''}
                  onClick={() => updateMonth({ splitMode: 'manual' })}
                  type="button"
                >
                  Manual
                </button>
              </div>
            </div>

            {selectedMonth.splitMode === 'salary' ? (
              <div className="split-fields">
                <MoneyInput
                  label={`Salário de ${personA}`}
                  onChange={(value) => updateMonth({ salaryA: value })}
                  value={selectedMonth.salaryA}
                />
                <MoneyInput
                  label={`Salário de ${personB}`}
                  onChange={(value) => updateMonth({ salaryB: value })}
                  value={selectedMonth.salaryB}
                />
                <div className="share-readout" aria-live="polite">
                  <span>{personA} <strong>{selectedCalc.valid ? privatePercent(selectedCalc.shareA) : '—'}</strong></span>
                  <span>{personB} <strong>{selectedCalc.valid ? privatePercent(selectedCalc.shareB) : '—'}</strong></span>
                </div>
                {!salaryMatchesDefaults && (
                  <button
                    className="text-button"
                    onClick={() =>
                      updateMonth({
                        salaryA: state.profile.defaultSalaryA,
                        salaryB: state.profile.defaultSalaryB,
                      })
                    }
                    type="button"
                  >
                    Usar salários padrão
                  </button>
                )}
              </div>
            ) : (
              <div className="split-fields split-fields--manual">
                <PercentInput
                  label={`Parte de ${personA}`}
                  onChange={(value) => updateMonth({ manualShareA: value })}
                  value={selectedMonth.manualShareA}
                />
                <div className="manual-remainder">
                  <span>Parte de {personB}</span>
                  <strong>{privatePercent(1 - selectedMonth.manualShareA / 10000)}</strong>
                </div>
              </div>
            )}

            {!selectedCalc.valid && <p className="inline-error" role="alert">{selectedCalc.error}</p>}
          </section>

          <section className="panel expense-panel">
            <div className="panel-heading">
              <div>
                <h2>Despesas</h2>
                <p>Fixas e mensais juntas. Cada linha pode ter um rateio próprio.</p>
              </div>
              <div className="button-row panel-actions">
                <label className="expense-sort-control">
                  <span>Ordenar</span>
                  <select
                    aria-label="Ordenar despesas"
                    onChange={(event) => setExpenseSort(event.target.value as ExpenseSort)}
                    value={expenseSort}
                  >
                    <option value="original">Ordem adicionada</option>
                    <option value="name">Nome A–Z</option>
                    <option value="total-desc">Maior valor</option>
                    <option value="total-asc">Menor valor</option>
                  </select>
                </label>
                <button className="button button--secondary" onClick={openExpenseDefaults} type="button">
                  Padrões
                </button>
                <button className="button button--dark" onClick={addExpense} type="button">
                  Adicionar despesa
                </button>
              </div>
            </div>

            {visibleExpenses.length > 0 ? (
              <div className="expense-table" role="table" aria-label="Despesas do mês">
                <div className="expense-head" role="row">
                  <span role="columnheader">Descrição</span>
                  <span role="columnheader">{personA}</span>
                  <span role="columnheader">{personB}</span>
                  <span role="columnheader">Rateio</span>
                  <span role="columnheader">Total</span>
                  <span className="sr-only" role="columnheader">Ações</span>
                </div>
                {visibleExpenses.map((expense) => {
                  const update = updateExpense;
                  const generalPerson = expense.generalFor === 'A' ? personA : personB;
                  return (
                    <div className="expense-row" key={`${expense.fixed ? 'fixed' : 'month'}-${expense.id}`} role="row">
                      <label className="description-field">
                        <span className="field-label mobile-only">Descrição</span>
                        <span className="description-control">
                          {expense.generalFor ? (
                            <span className="general-label" aria-label={`Gasto geral de ${generalPerson}`}>
                              Geral
                            </span>
                          ) : expense.fixed ? (
                            <span className="fixed-label">{expense.label || 'Sem descrição'}</span>
                          ) : (
                            <input
                              aria-label="Descrição da despesa"
                              onChange={(event) => update(expense.id, { label: event.target.value })}
                              placeholder="Ex.: aluguel"
                              value={expense.label}
                            />
                          )}
                          {expense.generalFor && <small>Total informado por {generalPerson}</small>}
                          {expense.fixed && <small>Fixa desde {formatMonth(expense.startKey)}</small>}
                        </span>
                      </label>
                      {expense.generalFor === 'B' ? (
                        <div className="not-applicable" role="cell"><span>—</span></div>
                      ) : (
                        <MoneyInput
                          disabled={expense.fixed}
                          label={`Pago por ${personA}`}
                          onChange={(value) => update(expense.id, { paidA: value })}
                          value={expense.paidA}
                        />
                      )}
                      {expense.generalFor === 'A' ? (
                        <div className="not-applicable" role="cell"><span>—</span></div>
                      ) : (
                        <MoneyInput
                          disabled={expense.fixed}
                          label={`Pago por ${personB}`}
                          onChange={(value) => update(expense.id, { paidB: value })}
                          value={expense.paidB}
                        />
                      )}
                      <div className="expense-split-cell" role="cell">
                        <span className="field-label mobile-only">Rateio</span>
                        <select
                          aria-label={`Rateio de ${expense.label || 'despesa'}`}
                          disabled={expense.fixed || Boolean(expense.generalFor)}
                          onChange={(event) =>
                            update(expense.id, {
                              splitMode: event.target.value as Expense['splitMode'],
                            })
                          }
                          value={expense.splitMode}
                        >
                          <option value="inherit">Padrão do mês</option>
                          <option value="manual">Personalizado</option>
                        </select>
                        {expense.splitMode === 'manual' && (
                          <PercentInput
                            disabled={expense.fixed}
                            label={`Parte de ${personA}`}
                            onChange={(value) => update(expense.id, { manualShareA: value })}
                            value={expense.manualShareA}
                          />
                        )}
                      </div>
                      <div className="row-total" role="cell">
                        <span className="field-label mobile-only">Total</span>
                        <strong>{expense.paidA + expense.paidB > 0 ? privateMoney(expense.paidA + expense.paidB) : '—'}</strong>
                      </div>
                      {expense.fixed ? (
                        <span aria-label="Despesa fixa configurada nos padrões" className="fixed-marker" role="img" title="Configurada nos padrões">F</span>
                      ) : (
                        <button
                          aria-label={`Excluir ${expense.generalFor ? `gasto geral de ${generalPerson}` : expense.label || 'despesa'}`}
                          className="icon-button"
                          onClick={() => removeExpense(expense)}
                          type="button"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
                <div className="expense-footer">
                  <span>Total</span>
                  <strong>{selectedCalc.total > 0 ? privateMoney(selectedCalc.total) : '—'}</strong>
                </div>
              </div>
            ) : (
              <div className="empty-state empty-state--expenses">
                <span className="empty-mark" aria-hidden="true">+</span>
                <div>
                  <strong>Nenhuma despesa neste mês</strong>
                  <small>Adicione uma despesa mensal ou configure seus padrões.</small>
                </div>
                <div className="button-row">
                  <button className="text-button" onClick={addExpense} type="button">Adicionar despesa</button>
                  <button className="text-button" onClick={openExpenseDefaults} type="button">Configurar padrões</button>
                </div>
              </div>
            )}
          </section>

          <div className="detail-grid">
            <section className="panel calculation-panel">
              <div className="panel-heading">
                <div>
                  <h2>Resumo do rateio</h2>
                  <p>Valores deste mês antes dos acertos.</p>
                </div>
              </div>
              <div className="calculation-lines">
                <div>
                  <span>{personA} pagou</span>
                  <strong>{privateMoney(selectedCalc.paidA)}</strong>
                  <small>Cota: {selectedCalc.valid ? privateMoney(selectedCalc.targetA) : '—'}</small>
                </div>
                <div>
                  <span>{personB} pagou</span>
                  <strong>{privateMoney(selectedCalc.paidB)}</strong>
                  <small>Cota: {selectedCalc.valid ? privateMoney(selectedCalc.targetB) : '—'}</small>
                </div>
              </div>
              <div className="month-result">
                <span>Acerto do mês</span>
                <strong>{selectedCalc.valid ? privateMoney(Math.abs(monthlyBalance)) : '—'}</strong>
                <small>{selectedCalc.valid ? balanceLabel(monthlyBalance, personA, personB) : selectedCalc.error}</small>
              </div>
            </section>

            <section className="panel settlement-panel">
              <div className="panel-heading">
                <div>
                  <h2>Acertos registrados</h2>
                  <p>Transferências realmente pagas neste mês.</p>
                </div>
                <button className="button button--secondary button--small" onClick={() => openSettlement()} type="button">
                  Registrar
                </button>
              </div>
              {selectedMonth.settlements.length > 0 ? (
                <div className="settlement-list">
                  {[...selectedMonth.settlements]
                    .sort((a, b) => a.date.localeCompare(b.date))
                    .map((settlement) => (
                      <article className="settlement-item" key={settlement.id}>
                        <div>
                          <strong>{privateMoney(settlement.amount)}</strong>
                          <span>
                            {settlement.direction === 'B_TO_A'
                              ? `${personB} → ${personA}`
                              : `${personA} → ${personB}`}
                          </span>
                          <small>{new Intl.DateTimeFormat('pt-BR').format(new Date(`${settlement.date}T12:00:00`))}{settlement.note ? ` · ${settlement.note}` : ''}</small>
                        </div>
                        <div className="item-actions">
                          <button className="text-button" onClick={() => openSettlement(settlement)} type="button">Editar</button>
                          <button className="text-button text-button--danger" onClick={() => deleteSettlement(settlement)} type="button">Excluir</button>
                        </div>
                      </article>
                    ))}
                </div>
              ) : (
                <div className="empty-state empty-state--small">
                  <span>Nenhum acerto registrado</span>
                </div>
              )}
            </section>
          </div>

          <div className="danger-row">
            <button className="text-button text-button--danger" onClick={deleteSelectedMonth} type="button">
              Excluir este mês
            </button>
          </div>
        </section>
      </div>

      {settingsOpen && (
        <Modal onClose={() => setSettingsOpen(false)} title="Configurações">
          <div className="modal-content">
            <section className="settings-section">
              <h3>Pessoas e salários padrão</h3>
              <p>Os salários padrão valem apenas para meses novos.</p>
              <div className="settings-grid">
                <label className="text-field">
                  <span>Primeira pessoa</span>
                  <input
                    maxLength={40}
                    onChange={(event) =>
                      setState((current) => ({
                        ...current,
                        profile: { ...current.profile, personA: event.target.value },
                      }))
                    }
                    value={state.profile.personA}
                  />
                </label>
                <MoneyInput
                  label="Salário padrão"
                  onChange={(value) => updateDefaultSalary('defaultSalaryA', 'salaryA', value)}
                  value={state.profile.defaultSalaryA}
                />
                <label className="text-field">
                  <span>Segunda pessoa</span>
                  <input
                    maxLength={40}
                    onChange={(event) =>
                      setState((current) => ({
                        ...current,
                        profile: { ...current.profile, personB: event.target.value },
                      }))
                    }
                    value={state.profile.personB}
                  />
                </label>
                <MoneyInput
                  label="Salário padrão"
                  onChange={(value) => updateDefaultSalary('defaultSalaryB', 'salaryB', value)}
                  value={state.profile.defaultSalaryB}
                />
              </div>
            </section>

            <section className="settings-section">
              <h3>Exportação e backup</h3>
              <p>A planilha organiza o histórico para leitura. O JSON serve para restaurar os dados no aplicativo.</p>
              <div className="button-row">
                <button className="button button--dark" onClick={() => void exportSpreadsheet()} type="button">
                  Exportar planilha
                </button>
                <button className="button button--secondary" onClick={exportBackup} type="button">Exportar backup</button>
                <button className="button button--secondary" onClick={() => importRef.current?.click()} type="button">Importar backup</button>
                <input
                  accept="application/json,.json"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void importBackup(file);
                  }}
                  ref={importRef}
                  type="file"
                />
              </div>
            </section>

            <section className="settings-section settings-section--danger">
              <h3>Apagar dados</h3>
              <p>Remove todo o histórico salvo neste navegador.</p>
              <button className="button button--danger" onClick={clearAll} type="button">Apagar tudo</button>
            </section>
          </div>
        </Modal>
      )}

      {expenseDefaultsOpen && (
        <Modal onClose={() => setExpenseDefaultsOpen(false)} title="Padrões de despesas">
          <div className="modal-content">
            <section className="settings-section">
              <h3>Como cada pessoa informa os gastos</h3>
              <p>Use despesas separadas ou um único total “Geral”.</p>
              <div className="entry-mode-grid">
                {(['A', 'B'] as const).map((person) => {
                  const modeField = `mode${person}` as 'modeA' | 'modeB';
                  const selectedMode = expenseDefaultsDraft[modeField];
                  const personName = person === 'A' ? personA : personB;
                  return (
                    <div className="entry-mode-card" key={person}>
                      <strong>{personName}</strong>
                      <div className="segmented" aria-label={`Forma de lançar gastos de ${personName}`}>
                        <button
                          aria-pressed={selectedMode === 'itemized'}
                          className={selectedMode === 'itemized' ? 'active' : ''}
                          onClick={() =>
                            setExpenseDefaultsDraft((current) => ({
                              ...current,
                              [modeField]: 'itemized',
                            }))
                          }
                          type="button"
                        >
                          Separados
                        </button>
                        <button
                          aria-pressed={selectedMode === 'general'}
                          className={selectedMode === 'general' ? 'active' : ''}
                          onClick={() =>
                            setExpenseDefaultsDraft((current) => ({
                              ...current,
                              [modeField]: 'general',
                            }))
                          }
                          type="button"
                        >
                          Geral
                        </button>
                      </div>
                      <small>
                        {selectedMode === 'general'
                          ? `Uma linha recebe o total pago por ${personName}.`
                          : 'Os padrões marcados aparecem como linhas separadas.'}
                      </small>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="settings-section">
              <h3>Gastos padrão por pessoa</h3>
              <p>Marque quem costuma informar cada gasto. O mesmo nome vira uma única linha.</p>
              {expenseDefaultsDraft.presets.length > 0 ? (
                <div className="preset-table" role="table" aria-label="Gastos padrão por pessoa">
                  <div className="preset-head" role="row">
                    <span role="columnheader">Gasto</span>
                    <span role="columnheader">{personA}</span>
                    <span role="columnheader">{personB}</span>
                    <span className="sr-only" role="columnheader">Ações</span>
                  </div>
                  {expenseDefaultsDraft.presets.map((preset) => (
                    <div className="preset-row" key={preset.id} role="row">
                      <input
                        aria-label="Nome do gasto padrão"
                        maxLength={60}
                        onChange={(event) =>
                          setExpenseDefaultsDraft((current) => ({
                            ...current,
                            presets: current.presets.map((item) =>
                              item.id === preset.id ? { ...item, label: event.target.value } : item,
                            ),
                          }))
                        }
                        value={preset.label}
                      />
                      <div className="preset-person-cell">
                        <label className="preset-check">
                          <input
                            aria-label={`${preset.label} para ${personA}`}
                            checked={preset.forA}
                            disabled={expenseDefaultsDraft.modeA === 'general'}
                            onChange={(event) =>
                              setExpenseDefaultsDraft((current) => ({
                                ...current,
                                presets: current.presets.map((item) =>
                                  item.id === preset.id ? { ...item, forA: event.target.checked } : item,
                                ),
                              }))
                            }
                            type="checkbox"
                          />
                          <span>Usar</span>
                        </label>
                        <MoneyInput
                          disabled={!preset.forA || expenseDefaultsDraft.modeA === 'general'}
                          label={`Valor padrão de ${personA}`}
                          onChange={(value) =>
                            setExpenseDefaultsDraft((current) => ({
                              ...current,
                              presets: current.presets.map((item) =>
                                item.id === preset.id ? { ...item, defaultPaidA: value } : item,
                              ),
                            }))
                          }
                          value={preset.defaultPaidA ?? 0}
                        />
                      </div>
                      <div className="preset-person-cell">
                        <label className="preset-check">
                          <input
                            aria-label={`${preset.label} para ${personB}`}
                            checked={preset.forB}
                            disabled={expenseDefaultsDraft.modeB === 'general'}
                            onChange={(event) =>
                              setExpenseDefaultsDraft((current) => ({
                                ...current,
                                presets: current.presets.map((item) =>
                                  item.id === preset.id ? { ...item, forB: event.target.checked } : item,
                                ),
                              }))
                            }
                            type="checkbox"
                          />
                          <span>Usar</span>
                        </label>
                        <MoneyInput
                          disabled={!preset.forB || expenseDefaultsDraft.modeB === 'general'}
                          label={`Valor padrão de ${personB}`}
                          onChange={(value) =>
                            setExpenseDefaultsDraft((current) => ({
                              ...current,
                              presets: current.presets.map((item) =>
                                item.id === preset.id ? { ...item, defaultPaidB: value } : item,
                              ),
                            }))
                          }
                          value={preset.defaultPaidB ?? 0}
                        />
                      </div>
                      <button
                        aria-label={`Remover padrão ${preset.label}`}
                        className="icon-button preset-remove"
                        onClick={() =>
                          setExpenseDefaultsDraft((current) => ({
                            ...current,
                            presets: current.presets.filter((item) => item.id !== preset.id),
                          }))
                        }
                        type="button"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="empty-state empty-state--small">Nenhum gasto padrão configurado</div>
              )}
              <div className="preset-add">
                <label className="text-field">
                  <span>Novo gasto padrão</span>
                  <input
                    maxLength={60}
                    onChange={(event) => setNewPresetLabel(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addExpensePreset();
                      }
                    }}
                    placeholder="Ex.: comida"
                    value={newPresetLabel}
                  />
                </label>
                <button className="button button--secondary" onClick={addExpensePreset} type="button">
                  Adicionar
                </button>
              </div>
            </section>

            <section className="settings-section">
              <h3>Despesas fixas</h3>
              <p>São configuradas aqui e aparecem automaticamente a partir do mês escolhido.</p>
              {fixedExpensesDraft.length > 0 ? (
                <div className="fixed-config-list">
                  {fixedExpensesDraft.map((expense, index) => (
                    <article className="fixed-config-card" key={expense.id}>
                      <div className="fixed-config-heading">
                        <strong>Fixa {index + 1}</strong>
                        <button
                          className="text-button text-button--danger"
                          onClick={() =>
                            setFixedExpensesDraft((current) =>
                              current.filter((item) => item.id !== expense.id),
                            )
                          }
                          type="button"
                        >
                          Excluir
                        </button>
                      </div>
                      <div className="settings-grid">
                        <label className="text-field">
                          <span>Descrição</span>
                          <input
                            maxLength={60}
                            onChange={(event) =>
                              updateFixedExpenseDraft(expense.id, { label: event.target.value })
                            }
                            placeholder="Ex.: aluguel"
                            value={expense.label}
                          />
                        </label>
                        <label className="text-field">
                          <span>A partir de</span>
                          <input
                            onChange={(event) =>
                              updateFixedExpenseDraft(expense.id, { startKey: event.target.value })
                            }
                            type="month"
                            value={expense.startKey}
                          />
                        </label>
                        <MoneyInput
                          disabled={expenseDefaultsDraft.modeA === 'general'}
                          label={`Pago por ${personA}`}
                          onChange={(value) => updateFixedExpenseDraft(expense.id, { paidA: value })}
                          value={expense.paidA}
                        />
                        <MoneyInput
                          disabled={expenseDefaultsDraft.modeB === 'general'}
                          label={`Pago por ${personB}`}
                          onChange={(value) => updateFixedExpenseDraft(expense.id, { paidB: value })}
                          value={expense.paidB}
                        />
                        <label className="text-field">
                          <span>Rateio</span>
                          <select
                            onChange={(event) =>
                              updateFixedExpenseDraft(expense.id, {
                                splitMode: event.target.value as Expense['splitMode'],
                              })
                            }
                            value={expense.splitMode}
                          >
                            <option value="inherit">Padrão do mês</option>
                            <option value="manual">Personalizado</option>
                          </select>
                        </label>
                        {expense.splitMode === 'manual' && (
                          <PercentInput
                            label={`Parte de ${personA}`}
                            onChange={(value) =>
                              updateFixedExpenseDraft(expense.id, { manualShareA: value })
                            }
                            value={expense.manualShareA}
                          />
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="empty-state empty-state--small">Nenhuma despesa fixa configurada</div>
              )}
              <button className="button button--secondary" onClick={addFixedExpenseDraft} type="button">
                Adicionar despesa fixa
              </button>
            </section>

            <label className="check-row">
              <input
                checked={applyDefaultsExisting}
                onChange={(event) => setApplyDefaultsExisting(event.target.checked)}
                type="checkbox"
              />
              <span>
                <strong>Aplicar também aos meses existentes</strong>
                <small>Adiciona as linhas que faltam com seus valores padrão e consolida quem usa “Geral”.</small>
              </span>
            </label>

            <div className="modal-footer">
              <button className="button button--secondary" onClick={() => setExpenseDefaultsOpen(false)} type="button">Cancelar</button>
              <button className="button button--dark" onClick={saveExpenseDefaults} type="button">Salvar padrões</button>
            </div>
          </div>
        </Modal>
      )}

      {monthModalOpen && (
        <Modal onClose={() => setMonthModalOpen(false)} title="Novo mês">
          <div className="modal-content">
            <label className="text-field">
              <span>Mês</span>
              <input
                onChange={(event) => setNewMonthKey(event.target.value)}
                type="month"
                value={newMonthKey}
              />
            </label>
            <label className="check-row">
              <input
                checked={copyPrevious}
                onChange={(event) => setCopyPrevious(event.target.checked)}
                type="checkbox"
              />
              <span>
                <strong>Copiar o mês anterior</strong>
                <small>Copia salários, rateio e despesas mensais; as fixas entram automaticamente e os acertos não são copiados.</small>
              </span>
            </label>
            <div className="modal-footer">
              <button className="button button--secondary" onClick={() => setMonthModalOpen(false)} type="button">Cancelar</button>
              <button className="button button--dark" onClick={createMonth} type="button">Criar mês</button>
            </div>
          </div>
        </Modal>
      )}

      {bulkOpen && (
        <Modal onClose={() => setBulkOpen(false)} title="Editar em massa">
          <div className="modal-content">
            <section className="settings-section">
              <h3>Intervalo</h3>
              <p>Somente os meses que já existem serão alterados.</p>
              <div className="settings-grid">
                <label className="text-field">
                  <span>Do mês</span>
                  <input
                    onChange={(event) => setBulkDraft((draft) => ({ ...draft, fromKey: event.target.value }))}
                    type="month"
                    value={bulkDraft.fromKey}
                  />
                </label>
                <label className="text-field">
                  <span>Até o mês</span>
                  <input
                    onChange={(event) => setBulkDraft((draft) => ({ ...draft, toKey: event.target.value }))}
                    type="month"
                    value={bulkDraft.toKey}
                  />
                </label>
              </div>
            </section>

            <section className="settings-section">
              <label className="check-row">
                <input
                  checked={bulkDraft.changeSalaries}
                  onChange={(event) => setBulkDraft((draft) => ({ ...draft, changeSalaries: event.target.checked }))}
                  type="checkbox"
                />
                <span>
                  <strong>Alterar salários</strong>
                  <small>Usa os mesmos salários em todo o intervalo.</small>
                </span>
              </label>
              {bulkDraft.changeSalaries && (
                <div className="settings-grid bulk-fields">
                  <MoneyInput
                    label={`Salário de ${personA}`}
                    onChange={(value) => setBulkDraft((draft) => ({ ...draft, salaryA: value }))}
                    value={bulkDraft.salaryA}
                  />
                  <MoneyInput
                    label={`Salário de ${personB}`}
                    onChange={(value) => setBulkDraft((draft) => ({ ...draft, salaryB: value }))}
                    value={bulkDraft.salaryB}
                  />
                </div>
              )}
            </section>

            <section className="settings-section">
              <label className="check-row">
                <input
                  checked={bulkDraft.changeSplit}
                  onChange={(event) => setBulkDraft((draft) => ({ ...draft, changeSplit: event.target.checked }))}
                  type="checkbox"
                />
                <span>
                  <strong>Alterar rateio padrão</strong>
                  <small>Não substitui o rateio personalizado de uma despesa.</small>
                </span>
              </label>
              {bulkDraft.changeSplit && (
                <div className="settings-grid bulk-fields">
                  <label className="text-field">
                    <span>Modo</span>
                    <select
                      onChange={(event) => setBulkDraft((draft) => ({ ...draft, splitMode: event.target.value as SplitMode }))}
                      value={bulkDraft.splitMode}
                    >
                      <option value="salary">Proporção salarial</option>
                      <option value="manual">Percentual manual</option>
                    </select>
                  </label>
                  {bulkDraft.splitMode === 'manual' && (
                    <PercentInput
                      label={`Parte de ${personA}`}
                      onChange={(value) => setBulkDraft((draft) => ({ ...draft, manualShareA: value }))}
                      value={bulkDraft.manualShareA}
                    />
                  )}
                </div>
              )}
            </section>

            <section className="settings-section">
              <label className="check-row">
                <input
                  checked={bulkDraft.changeExpense}
                  disabled={distinctExpenseLabels.length === 0}
                  onChange={(event) => setBulkDraft((draft) => ({ ...draft, changeExpense: event.target.checked }))}
                  type="checkbox"
                />
                <span>
                  <strong>Alterar uma despesa por descrição</strong>
                  <small>Atualiza todas as linhas mensais com o mesmo nome no intervalo.</small>
                </span>
              </label>
              {bulkDraft.changeExpense && (
                <div className="bulk-expense-fields bulk-fields">
                  <label className="text-field">
                    <span>Despesa</span>
                    <select
                      onChange={(event) => setBulkDraft((draft) => ({ ...draft, expenseLabel: event.target.value }))}
                      value={bulkDraft.expenseLabel}
                    >
                      {distinctExpenseLabels.map((label) => <option key={label} value={label}>{label}</option>)}
                    </select>
                  </label>
                  <div className="settings-grid">
                    <MoneyInput
                      label={`Pago por ${personA}`}
                      onChange={(value) => setBulkDraft((draft) => ({ ...draft, expensePaidA: value }))}
                      value={bulkDraft.expensePaidA}
                    />
                    <MoneyInput
                      label={`Pago por ${personB}`}
                      onChange={(value) => setBulkDraft((draft) => ({ ...draft, expensePaidB: value }))}
                      value={bulkDraft.expensePaidB}
                    />
                  </div>
                  <div className="settings-grid">
                    <label className="text-field">
                      <span>Rateio da despesa</span>
                      <select
                        onChange={(event) => setBulkDraft((draft) => ({
                          ...draft,
                          expenseSplitMode: event.target.value as Expense['splitMode'],
                        }))}
                        value={bulkDraft.expenseSplitMode}
                      >
                        <option value="inherit">Padrão do mês</option>
                        <option value="manual">Personalizado</option>
                      </select>
                    </label>
                    {bulkDraft.expenseSplitMode === 'manual' && (
                      <PercentInput
                        label={`Parte de ${personA}`}
                        onChange={(value) => setBulkDraft((draft) => ({ ...draft, expenseManualShareA: value }))}
                        value={bulkDraft.expenseManualShareA}
                      />
                    )}
                  </div>
                </div>
              )}
            </section>

            <div className="modal-footer">
              <button className="button button--secondary" onClick={() => setBulkOpen(false)} type="button">Cancelar</button>
              <button className="button button--dark" onClick={applyBulkChanges} type="button">Aplicar alterações</button>
            </div>
          </div>
        </Modal>
      )}

      {settlementOpen && (
        <Modal onClose={() => setSettlementOpen(false)} title={editingSettlementId ? 'Editar acerto' : 'Registrar acerto'}>
          <div className="modal-content">
            <label className="text-field">
              <span>Data</span>
              <input
                onChange={(event) =>
                  setSettlementDraft((draft) => ({ ...draft, date: event.target.value }))
                }
                type="date"
                value={settlementDraft.date}
              />
            </label>
            <label className="text-field">
              <span>Direção da transferência</span>
              <select
                onChange={(event) =>
                  setSettlementDraft((draft) => ({
                    ...draft,
                    direction: event.target.value as SettlementDirection,
                  }))
                }
                value={settlementDraft.direction}
              >
                <option value="B_TO_A">{personB} pagou {personA}</option>
                <option value="A_TO_B">{personA} pagou {personB}</option>
              </select>
            </label>
            <MoneyInput
              label="Valor pago"
              onChange={(value) =>
                setSettlementDraft((draft) => ({ ...draft, amount: value }))
              }
              value={settlementDraft.amount}
            />
            <label className="text-field">
              <span>Nota opcional</span>
              <input
                maxLength={100}
                onChange={(event) =>
                  setSettlementDraft((draft) => ({ ...draft, note: event.target.value }))
                }
                placeholder="Ex.: PIX"
                value={settlementDraft.note}
              />
            </label>
            <div className="modal-footer">
              <button className="button button--secondary" onClick={() => setSettlementOpen(false)} type="button">Cancelar</button>
              <button className="button button--dark" onClick={saveSettlement} type="button">Salvar acerto</button>
            </div>
          </div>
        </Modal>
      )}

      {toast && <div aria-live="polite" className="toast" role="status">{toast}</div>}
    </main>
  );
}
