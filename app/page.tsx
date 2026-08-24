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

type Expense = {
  id: string;
  label: string;
  paidA: number;
  paidB: number;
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

type AppStateV1 = {
  schemaVersion: 1;
  profile: {
    personA: string;
    personB: string;
    defaultSalaryA: number;
    defaultSalaryB: number;
  };
  months: MonthRecord[];
};

type StorageState = 'ok' | 'unavailable' | 'corrupt';

const STORAGE_KEY = 'contas-a-dois:v1';
const currency = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});

const uid = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const currentMonthKey = () => new Date().toISOString().slice(0, 7);
const todayKey = () => new Date().toISOString().slice(0, 10);

function makeBlankMonth(
  key: string,
  profile: AppStateV1['profile'],
  id = uid(),
): MonthRecord {
  return {
    id,
    key,
    salaryA: profile.defaultSalaryA,
    salaryB: profile.defaultSalaryB,
    splitMode: 'salary',
    manualShareA: 5000,
    expenses: [],
    settlements: [],
  };
}

function createInitialState(): AppStateV1 {
  const year = currentMonthKey().slice(0, 4);
  const profile = {
    personA: 'Pessoa 1',
    personB: 'Pessoa 2',
    defaultSalaryA: 0,
    defaultSalaryB: 0,
  };
  return {
    schemaVersion: 1,
    profile,
    months: Array.from({ length: 12 }, (_, index) => {
      const key = year + '-' + String(index + 1).padStart(2, '0');
      return makeBlankMonth(key, profile, 'month-' + key);
    }),
  };
}

function isPristineSingleMonth(state: AppStateV1) {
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
    month.settlements.length === 0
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
    cents === 0 ? '' : (cents / 100).toFixed(2).replace('.', ',');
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
          placeholder="0,00"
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
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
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
  const [state, setState] = useState<AppStateV1>(() => createInitialState());
  const [selectedKey, setSelectedKey] = useState(() => currentMonthKey());
  const [hydrated, setHydrated] = useState(false);
  const [storageState, setStorageState] = useState<StorageState>('ok');
  const [corruptRaw, setCorruptRaw] = useState('');
  const [toast, setToast] = useState('');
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
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = parseBackup<AppStateV1>(raw);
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

  const sortedMonths = useMemo(
    () => [...state.months].sort((a, b) => a.key.localeCompare(b.key)),
    [state.months],
  );
  const monthGroups = useMemo(
    () => sortedMonths.reduce<Array<{ year: string; months: MonthRecord[] }>>((groups, month) => {
      const year = month.key.slice(0, 4);
      const lastGroup = groups.at(-1);
      if (lastGroup?.year === year) lastGroup.months.push(month);
      else groups.push({ year, months: [month] });
      return groups;
    }, []),
    [sortedMonths],
  );
  const timeline = useMemo(
    () => calculateTimeline(state.months as unknown[]) as CalculatedMonth[],
    [state.months],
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
    updateMonth({
      expenses: [
        ...selectedMonth.expenses,
        { id: uid(), label: '', paidA: 0, paidB: 0 },
      ],
    });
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
        : makeBlankMonth(newMonthKey, state.profile);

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
      const fresh = makeBlankMonth(currentMonthKey(), state.profile);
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

  const exportBackup = () => {
    downloadText(
      JSON.stringify(state, null, 2),
      `contas-a-dois-${todayKey()}.json`,
    );
    setToast('Backup exportado.');
  };

  const importBackup = async (file: File) => {
    if (file.size > 5_000_000) {
      setToast('O arquivo é grande demais.');
      return;
    }
    try {
      const parsed = parseBackup<AppStateV1>(await file.text());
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
    if (!window.confirm('Apagar todos os meses, despesas e acertos deste navegador?')) return;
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

  if (!selectedMonth || !selectedCalc) return null;

  const cumulative = selectedCalc.cumulative;
  const cumulativeAmount = Math.abs(cumulative);
  const monthlyBalance = selectedCalc.monthBalance;
  const salaryMatchesDefaults =
    selectedMonth.salaryA === state.profile.defaultSalaryA &&
    selectedMonth.salaryB === state.profile.defaultSalaryB;

  return (
    <main className="site">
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
            <button className="button button--secondary" onClick={() => setSettingsOpen(true)} type="button">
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
            {sortedMonths.map((month, index) => {
              const calculation = timeline.find((item) => item.key === month.key);
              const year = month.key.slice(0, 4);
              const previousYear = sortedMonths[index - 1]?.key.slice(0, 4);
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
                      <small>{money(calculation?.total ?? 0)}</small>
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
            <button className="button button--secondary" onClick={duplicateSelectedMonth} type="button">
              Duplicar mês
            </button>
          </div>

          <section className="summary-grid" aria-label="Resumo do mês">
            <article className="balance-card">
              <p>Saldo até este mês</p>
              <strong>{selectedCalc.valid ? money(cumulativeAmount) : '—'}</strong>
              <span>
                {selectedCalc.valid
                  ? balanceLabel(cumulative, personA, personB)
                  : 'Defina o rateio deste mês'}
              </span>
            </article>
            <article className="total-card">
              <p>Total do mês</p>
              <strong>{money(selectedCalc.total)}</strong>
              <span>{selectedMonth.expenses.length} {selectedMonth.expenses.length === 1 ? 'despesa' : 'despesas'}</span>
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
                  <span>{personA} <strong>{selectedCalc.valid ? `${percent(selectedCalc.shareA)}%` : '—'}</strong></span>
                  <span>{personB} <strong>{selectedCalc.valid ? `${percent(selectedCalc.shareB)}%` : '—'}</strong></span>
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
                  <strong>{percent(1 - selectedMonth.manualShareA / 10000)}%</strong>
                </div>
              </div>
            )}

            {!selectedCalc.valid && <p className="inline-error" role="alert">{selectedCalc.error}</p>}
          </section>

          <section className="panel expense-panel">
            <div className="panel-heading">
              <div>
                <h2>Despesas</h2>
                <p>Preencha o valor pago por cada pessoa.</p>
              </div>
              <button className="button button--dark" onClick={addExpense} type="button">
                Adicionar despesa
              </button>
            </div>

            {selectedMonth.expenses.length > 0 ? (
              <div className="expense-table" role="table" aria-label="Despesas do mês">
                <div className="expense-head" role="row">
                  <span role="columnheader">Descrição</span>
                  <span role="columnheader">{personA}</span>
                  <span role="columnheader">{personB}</span>
                  <span role="columnheader">Total</span>
                  <span className="sr-only" role="columnheader">Ações</span>
                </div>
                {selectedMonth.expenses.map((expense) => (
                  <div className="expense-row" key={expense.id} role="row">
                    <label className="description-field">
                      <span className="field-label mobile-only">Descrição</span>
                      <input
                        aria-label="Descrição da despesa"
                        onChange={(event) => updateExpense(expense.id, { label: event.target.value })}
                        placeholder="Ex.: aluguel"
                        value={expense.label}
                      />
                    </label>
                    <MoneyInput
                      label={`Pago por ${personA}`}
                      onChange={(value) => updateExpense(expense.id, { paidA: value })}
                      value={expense.paidA}
                    />
                    <MoneyInput
                      label={`Pago por ${personB}`}
                      onChange={(value) => updateExpense(expense.id, { paidB: value })}
                      value={expense.paidB}
                    />
                    <div className="row-total" role="cell">
                      <span className="field-label mobile-only">Total</span>
                      <strong>{money(expense.paidA + expense.paidB)}</strong>
                    </div>
                    <button
                      aria-label={`Excluir ${expense.label || 'despesa'}`}
                      className="icon-button"
                      onClick={() => removeExpense(expense)}
                      type="button"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <div className="expense-footer">
                  <span>Total</span>
                  <strong>{money(selectedCalc.total)}</strong>
                </div>
              </div>
            ) : (
              <div className="empty-state">
                <strong>Nenhuma despesa</strong>
                <button className="text-button" onClick={addExpense} type="button">Adicionar</button>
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
                  <strong>{money(selectedCalc.paidA)}</strong>
                  <small>Cota: {selectedCalc.valid ? money(selectedCalc.targetA) : '—'}</small>
                </div>
                <div>
                  <span>{personB} pagou</span>
                  <strong>{money(selectedCalc.paidB)}</strong>
                  <small>Cota: {selectedCalc.valid ? money(selectedCalc.targetB) : '—'}</small>
                </div>
              </div>
              <div className="month-result">
                <span>Acerto do mês</span>
                <strong>{selectedCalc.valid ? money(Math.abs(monthlyBalance)) : '—'}</strong>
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
                          <strong>{money(settlement.amount)}</strong>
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
              <h3>Backup local</h3>
              <p>O arquivo JSON contém todo o histórico e pode ser restaurado neste ou em outro navegador.</p>
              <div className="button-row">
                <button className="button button--dark" onClick={exportBackup} type="button">Exportar backup</button>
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
                <small>Copia salários, rateio e despesas; os acertos não são copiados.</small>
              </span>
            </label>
            <div className="modal-footer">
              <button className="button button--secondary" onClick={() => setMonthModalOpen(false)} type="button">Cancelar</button>
              <button className="button button--dark" onClick={createMonth} type="button">Criar mês</button>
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
