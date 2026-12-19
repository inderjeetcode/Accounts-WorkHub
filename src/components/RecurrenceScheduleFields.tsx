import React from 'react';
import {
  WEEKDAY_OPTIONS,
  WEEK_ORDINAL_OPTIONS,
  describeRecurrenceRule,
} from '../lib/recurrenceFormat';
import type {
  CustomRecurrenceUnit,
  MonthlyRecurrenceMode,
  RecurrenceFrequency,
  RecurringRule,
} from '../types/workhub';

export interface RecurrenceScheduleState {
  frequency: RecurrenceFrequency;
  weekdays: number[];
  monthlyMode: MonthlyRecurrenceMode;
  monthlyDay: number;
  monthlyWeekOrdinal: number;
  monthlyWeekday: number;
  customUnit: CustomRecurrenceUnit;
  customInterval: number;
  startDate: string;
  endDate: string;
}

interface RecurrenceScheduleFieldsProps {
  value: RecurrenceScheduleState;
  onChange: (next: RecurrenceScheduleState) => void;
  compact?: boolean;
}

export const RecurrenceScheduleFields: React.FC<RecurrenceScheduleFieldsProps> = ({
  value,
  onChange,
  compact = false,
}) => {
  const toggleWeekday = (d: number) => {
    const exists = value.weekdays.includes(d);
    const next = exists
      ? value.weekdays.length > 1
        ? value.weekdays.filter((x) => x !== d)
        : value.weekdays
      : [...value.weekdays, d];
    onChange({ ...value, weekdays: next });
  };

  const toggleCustomWeekday = (d: number) => {
    const exists = value.weekdays.includes(d);
    const next = exists
      ? value.weekdays.filter((x) => x !== d)
      : [...value.weekdays, d];
    onChange({ ...value, weekdays: next });
  };

  const handleFrequencyChange = (freq: RecurrenceFrequency) => {
    let nextWeekdays = value.weekdays;
    if (freq === 'WEEKLY' && nextWeekdays.length === 0) {
      nextWeekdays = [1];
    }
    onChange({ ...value, frequency: freq, weekdays: nextWeekdays });
  };

  const previewRule: RecurringRule = {
    ruleId: 'preview',
    title: '',
    description: '',
    assignedTo: '',
    createdBy: '',
    frequency: value.frequency,
    weekdays: value.weekdays,
    monthlyDay: value.monthlyDay,
    monthlyMode: value.monthlyMode,
    monthlyWeekOrdinal: value.monthlyWeekOrdinal,
    monthlyWeekday: value.monthlyWeekday,
    customUnit: value.customUnit,
    customInterval: value.customInterval,
    customIntervalDays:
      value.customUnit === 'DAYS'
        ? value.customInterval
        : value.customUnit === 'WEEKS'
          ? value.customInterval * 7
          : undefined,
    startDate: value.startDate,
    endDate: value.endDate || undefined,
    priority: 'MEDIUM',
    categoryId: '',
    isLocked: false,
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };

  const renderMonthlySelector = (allowLabel?: string) => (
    <div className="space-y-2.5">
      <label className="block text-xs font-semibold">
        {allowLabel ?? 'Monthly Schedule'}
      </label>
      <div className="inline-flex rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] p-1 gap-1">
        <button
          type="button"
          onClick={() => onChange({ ...value, monthlyMode: 'DAY_OF_MONTH' })}
          className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
            value.monthlyMode === 'DAY_OF_MONTH'
              ? 'bg-[#6652ED] text-white'
              : 'text-[#54526D] dark:text-[#B3B0CA] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]'
          }`}
        >
          Specific Date
        </button>
        <button
          type="button"
          onClick={() => onChange({ ...value, monthlyMode: 'WEEKDAY_PATTERN' })}
          className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
            value.monthlyMode === 'WEEKDAY_PATTERN'
              ? 'bg-[#6652ED] text-white'
              : 'text-[#54526D] dark:text-[#B3B0CA] hover:bg-[#F5F2FF] dark:hover:bg-[#26233D]'
          }`}
        >
          Weekday Pattern
        </button>
      </div>

      {value.monthlyMode === 'DAY_OF_MONTH' ? (
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs text-[#54526D] dark:text-[#B3B0CA]">Repeat on day</span>
          <input
            type="number"
            min={1}
            max={31}
            value={value.monthlyDay}
            onChange={(e) =>
              onChange({
                ...value,
                monthlyDay: Math.min(31, Math.max(1, Number(e.target.value) || 1)),
              })
            }
            className="w-20 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
          />
          <span className="text-[11px] text-[#85839A]">
            Shorter months automatically use the last valid day (e.g., Feb 28/29).
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs text-[#54526D] dark:text-[#B3B0CA]">Repeat on the</span>
          <select
            value={value.monthlyWeekOrdinal}
            onChange={(e) => onChange({ ...value, monthlyWeekOrdinal: Number(e.target.value) })}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
          >
            {WEEK_ORDINAL_OPTIONS.map((o) => (
              <option key={o.val} value={o.val}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            value={value.monthlyWeekday}
            onChange={(e) => onChange({ ...value, monthlyWeekday: Number(e.target.value) })}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
          >
            {WEEKDAY_OPTIONS.map((w) => (
              <option key={w.val} value={w.val}>
                {w.long}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );

  return (
    <div
      className={`rounded-xl bg-[#F5F2FF]/70 dark:bg-[#26233D]/60 border border-[#EAE7F7] dark:border-[#2E2B48] space-y-3 ${
        compact ? 'p-3.5' : 'p-4'
      }`}
    >
      <div>
        <label className="block text-xs font-semibold mb-1.5">Recurrence Frequency</label>
        <div className="grid grid-cols-4 gap-1.5">
          {(['DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM'] as const).map((freq) => (
            <button
              key={freq}
              type="button"
              onClick={() => handleFrequencyChange(freq)}
              className={`py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                value.frequency === freq
                  ? 'bg-[#6652ED] text-white border-[#6652ED]'
                  : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48] text-[#54526D] dark:text-[#B3B0CA]'
              }`}
            >
              {freq.charAt(0) + freq.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
      </div>

      {value.frequency === 'WEEKLY' && (
        <div>
          <label className="block text-xs font-semibold mb-1.5">
            Select Weekdays (multiple allowed)
          </label>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAY_OPTIONS.map((w) => (
              <button
                key={w.val}
                type="button"
                onClick={() => toggleWeekday(w.val)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                  value.weekdays.includes(w.val)
                    ? 'bg-[#6652ED] text-white border-[#6652ED]'
                    : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48]'
                }`}
              >
                {w.short}
              </button>
            ))}
          </div>
        </div>
      )}

      {value.frequency === 'MONTHLY' && renderMonthlySelector('Monthly Repeat Pattern')}

      {value.frequency === 'CUSTOM' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-semibold">Repeat every</span>
            <input
              type="number"
              min={1}
              max={365}
              value={value.customInterval}
              onChange={(e) =>
                onChange({
                  ...value,
                  customInterval: Math.min(365, Math.max(1, Number(e.target.value) || 1)),
                })
              }
              className="w-20 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs font-mono-num"
            />
            <select
              value={value.customUnit}
              onChange={(e) =>
                onChange({
                  ...value,
                  customUnit: e.target.value as CustomRecurrenceUnit,
                  weekdays: e.target.value === 'WEEKS' ? value.weekdays : [],
                })
              }
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] text-xs"
            >
              <option value="DAYS">Days</option>
              <option value="WEEKS">Weeks</option>
              <option value="MONTHS">Months</option>
            </select>
          </div>

          {value.customUnit === 'WEEKS' && (
            <div>
              <label className="block text-xs font-semibold mb-1.5">
                Repeat on Weekdays (optional — leave empty to use start date weekday)
              </label>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_OPTIONS.map((w) => (
                  <button
                    key={w.val}
                    type="button"
                    onClick={() => toggleCustomWeekday(w.val)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                      value.weekdays.includes(w.val)
                        ? 'bg-[#6652ED] text-white border-[#6652ED]'
                        : 'bg-white dark:bg-[#1C1A2E] border-[#EAE7F7] dark:border-[#2E2B48]'
                    }`}
                  >
                    {w.short}
                  </button>
                ))}
              </div>
            </div>
          )}

          {value.customUnit === 'MONTHS' && renderMonthlySelector('Monthly Rule for Custom Interval')}
        </div>
      )}

      <div className="pt-2 border-t border-[#EAE7F7]/80 dark:border-[#2E2B48]/80 text-[11px] font-medium text-[#5142B9] dark:text-[#B3A7FF]">
        Schedule preview: {describeRecurrenceRule(previewRule)} · Start {value.startDate}
        {value.endDate ? ` · Ends ${value.endDate}` : ' · No end date'}
      </div>
    </div>
  );
};
