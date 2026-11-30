import { CalendarRange, Loader2, Search } from "lucide-react";
import type {
  ISODate,
  SupplierQuery,
  TimeGranularity,
  TimeWindowPreset,
} from "@/types";
import { DEMO_PERSONA_LABELS, listDemoSuppliers } from "@/adapters";
import { GRANULARITY_LABELS, PRESET_LABELS } from "@/utils/time";

/**
 * 筛选栏：供应商编码 + 时间窗口 + 环比开关。
 *
 * 分层约束（SPEC.md）：
 * - 组件是受控组件，只负责收集与回传查询参数，不自行发请求；
 * - 时间窗口的合法性校验走 utils/time 的 isValidWindow，不在组件里写正则；
 * - 组件内不出现任何业务默认值（如"最近 30 天"的字面日期），
 *   预设一律由 utils/time 的 createWindowFromPreset 生成。
 *
 * 供应商输入：自由文本 + datalist 快捷项。
 * 真实模式下用户要能直接输入任意供应商 ID/编码（如 `1908`），
 * 演示供应商仍作为快捷候选保留；提交时统一 trim，避免尾随空格解析失败。
 */

export interface FilterBarProps {
  /** 当前查询参数（受控） */
  query: SupplierQuery;
  /** 查询参数变更回调 */
  onChange: (next: SupplierQuery) => void;
  /** 点击"查询"时触发，由页面层调 adapters 取数 */
  onSubmit: (query: SupplierQuery) => void;
  /** 窗口预设变更（由页面层用 createWindowFromPreset 重建窗口） */
  onPresetChange: (preset: TimeWindowPreset) => void;
  /** 查询锚点日，用于把预设换算成具体窗口 */
  today: ISODate;
  /** 是否禁用（加载中 / 错误重试中） */
  disabled?: boolean;
  /** 校验错误，key 为字段名 */
  errors?: Partial<Record<"supplierCode" | "window", string>>;
  className?: string;
}

/** 预设下拉顺序（展示顺序与 utils/time 的标签映射保持一致） */
const PRESET_ORDER: TimeWindowPreset[] = [
  "last_7d",
  "last_30d",
  "last_90d",
  "last_12m",
  "ytd",
  "custom",
];

const GRANULARITY_ORDER: TimeGranularity[] = [
  "day",
  "week",
  "month",
  "quarter",
];

const CONTROL_CLASS =
  "h-9 w-full rounded-control border border-border-strong bg-surface px-2.5 text-sm text-text " +
  "focus:border-action-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-surface-sunken " +
  "disabled:text-text-subtle";

const LABEL_CLASS = "mb-1.5 block text-xs font-semibold text-text-muted";

export function FilterBar({
  query,
  onChange,
  onSubmit,
  onPresetChange,
  today,
  disabled = false,
  errors,
  className,
}: FilterBarProps) {
  const suppliers = listDemoSuppliers();
  const isCustom = query.window.preset === "custom";

  const patchWindow = (patch: Partial<SupplierQuery["window"]>) => {
    onChange({ ...query, window: { ...query.window, ...patch } });
  };

  return (
    <form
      className={`rounded-card border border-border bg-surface p-4 ${className ?? ""}`.trim()}
      onSubmit={(event) => {
        event.preventDefault();
        // 提交时规整编码：去掉首尾空白，保证纯数字 ID 能被适配器解析
        if (!disabled) {
          onSubmit({ ...query, supplierCode: query.supplierCode.trim() });
        }
      }}
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(240px,1.4fr)_minmax(180px,1fr)_minmax(150px,0.9fr)_auto]">
        {/* 供应商 */}
        <div>
          <label className={LABEL_CLASS} htmlFor="filter-supplier">
            供应商 ID / 编码
          </label>
          <input
            id="filter-supplier"
            type="text"
            list="filter-supplier-options"
            autoComplete="off"
            spellCheck={false}
            className={CONTROL_CLASS}
            placeholder="输入供应商 ID（如 1908）或选择演示供应商"
            value={query.supplierCode}
            disabled={disabled}
            onChange={(event) =>
              onChange({ ...query, supplierCode: event.target.value })
            }
            onKeyDown={(event) => {
              // 回车即查询：与点击「查询」等价，方便快速切换供应商
              if (event.key === "Enter") {
                event.preventDefault();
                if (!disabled) {
                  onSubmit({
                    ...query,
                    supplierCode: query.supplierCode.trim(),
                  });
                }
              }
            }}
          />
          <datalist id="filter-supplier-options">
            {suppliers.map((supplier) => (
              <option key={supplier.code} value={supplier.code}>
                {`${supplier.name}${
                  supplier.persona
                    ? `（${DEMO_PERSONA_LABELS[supplier.persona]}）`
                    : ""
                }`}
              </option>
            ))}
          </datalist>
          {errors?.supplierCode ? (
            <p className="mt-1.5 text-xs text-status-critical">
              {errors.supplierCode}
            </p>
          ) : null}
        </div>

        {/* 时间窗口预设 */}
        <div>
          <label className={LABEL_CLASS} htmlFor="filter-preset">
            时间窗口
          </label>
          <select
            id="filter-preset"
            className={CONTROL_CLASS}
            value={query.window.preset}
            disabled={disabled}
            onChange={(event) =>
              onPresetChange(event.target.value as TimeWindowPreset)
            }
          >
            {PRESET_ORDER.map((preset) => (
              <option key={preset} value={preset}>
                {PRESET_LABELS[preset]}
              </option>
            ))}
          </select>
        </div>

        {/* 自定义区间 */}
        {isCustom ? (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={LABEL_CLASS} htmlFor="filter-start">
                起始
              </label>
              <input
                id="filter-start"
                type="date"
                className={CONTROL_CLASS}
                value={query.window.start}
                max={query.window.end || today}
                disabled={disabled}
                onChange={(event) => patchWindow({ start: event.target.value })}
              />
            </div>
            <div>
              <label className={LABEL_CLASS} htmlFor="filter-end">
                结束
              </label>
              <input
                id="filter-end"
                type="date"
                className={CONTROL_CLASS}
                value={query.window.end}
                max={today}
                disabled={disabled}
                onChange={(event) => patchWindow({ end: event.target.value })}
              />
            </div>
          </div>
        ) : (
          <div>
            <label className={LABEL_CLASS} htmlFor="filter-granularity">
              趋势粒度
            </label>
            <select
              id="filter-granularity"
              className={CONTROL_CLASS}
              value={query.window.granularity}
              disabled={disabled}
              onChange={(event) =>
                patchWindow({
                  granularity: event.target.value as TimeGranularity,
                })
              }
            >
              {GRANULARITY_ORDER.map((granularity) => (
                <option key={granularity} value={granularity}>
                  {GRANULARITY_LABELS[granularity]}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 查询按钮 */}
        <div className="flex items-end">
          <button
            type="submit"
            disabled={disabled}
            className="btn-primary h-9 px-5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-action-300"
          >
            {disabled ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="size-4" aria-hidden="true" />
            )}
            {disabled ? "取数中" : "查询"}
          </button>
        </div>
      </div>

      {/* 环比与当前解析出的窗口 */}
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3">
        <label className="flex cursor-pointer items-center gap-2 text-sm text-text-muted">
          <input
            type="checkbox"
            className="size-4 rounded-control border-border-strong text-action-600 focus:ring-action-300"
            checked={query.compareMode === "previous_period"}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                ...query,
                compareMode: event.target.checked ? "previous_period" : "none",
              })
            }
          />
          与上一等长周期对比
        </label>

        <p className="flex items-center gap-1.5 text-xs text-text-subtle">
          <CalendarRange className="size-3.5" aria-hidden="true" />
          <span className="font-mono">
            {query.window.start} ~ {query.window.end}
          </span>
          <span>· {GRANULARITY_LABELS[query.window.granularity]}</span>
          <span>· {query.window.timezone}</span>
        </p>

        {errors?.window ? (
          <p className="text-xs text-status-critical">{errors.window}</p>
        ) : null}
      </div>
    </form>
  );
}

export default FilterBar;
