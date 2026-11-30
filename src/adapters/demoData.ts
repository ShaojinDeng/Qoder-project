import type {
  FailureStage,
  NormalizedRecord,
  NormalizedRecordKind,
  OwnershipParty,
  SupplierProfile,
  TimeWindow,
} from "@/types";
import { createDemoOrigin } from "./demo";

/** 可复现的伪随机数发生器（LCG） */
export interface SeededRandom {
  next(): number;
  /** [min, max] 闭区间整数 */
  int(min: number, max: number): number;
  /** [min, max) 浮点 */
  float(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
}

/** 由字符串派生 32 位种子 */
export function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function createSeededRandom(seed: number): SeededRandom {
  let state = seed >>> 0 || 1;

  const next = () => {
    // Numerical Recipes LCG 参数
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };

  return {
    next,
    int: (min, max) => Math.floor(next() * (max - min + 1)) + min,
    float: (min, max) => next() * (max - min) + min,
    pick: (items) => items[Math.floor(next() * items.length)] ?? items[0],
  };
}

/**
 * 演示数据生成器（酒店分销链路）。
 *
 * 硬性要求（SPEC.md）：
 * 1. 确定性——同一 (supplierCode, window) 永远产出同一份数据，
 *    因此使用带种子的 LCG，禁止 Math.random() / Date.now() 参与取值；
 * 2. 所有产物的 origin.provenance === "demo"，UI 必须显示 [演示数据]；
 * 3. 供应商名称、酒店 ID 等标识均为脱敏占位，不含任何真实商家信息；
 * 4. 这里的数字只为验证渲染与计算链路，不代表任何真实业务事实；
 * 5. 链路记录严格按"上游成功才可能产生下游"的方式生成，
 *    因此漏斗各环节计数天然单调不增（这是聚合层要断言的不变量）。
 */

/** 演示供应商画像：决定链路各环节的通过率与耗时特征 */
export type DemoPersona = "normal" | "verify_intercept_high" | "latency_spike";

/** 画像中文名，仅用于演示数据说明 */
export const DEMO_PERSONA_LABELS: Record<DemoPersona, string> = {
  normal: "链路平稳型",
  verify_intercept_high: "验价拦截偏高型",
  latency_spike: "耗时抖动型",
};

interface PersonaProfile {
  id: DemoPersona;
  /** 查价返回报价准确的比例 */
  accuracyRate: number;
  /** 查价返回有效有房的比例 */
  availabilityRate: number;
  /** 有效有房后用户继续验价的比例 */
  verifyRequestRate: number;
  /** 验价通过（价格与库存一致）的比例 */
  verifyMatchRate: number;
  /** 验价通过后提交下单的比例 */
  orderRequestRate: number;
  /** 下单请求被供应商确认出单的比例 */
  orderSuccessRate: number;
  /** 查价耗时特征（毫秒） */
  latency: {
    base: number;
    jitter: number;
    spikeProbability: number;
    spikeFactor: number;
  };
  /** 额外噪声事件（我方侧 / 待排查）的产生概率 */
  noiseEventRate: number;
}

const PERSONA_PROFILES: Record<DemoPersona, PersonaProfile> = {
  normal: {
    id: "normal",
    accuracyRate: 0.985,
    availabilityRate: 0.82,
    verifyRequestRate: 0.55,
    verifyMatchRate: 0.965,
    orderRequestRate: 0.7,
    orderSuccessRate: 0.975,
    latency: { base: 300, jitter: 180, spikeProbability: 0.04, spikeFactor: 3 },
    noiseEventRate: 0.05,
  },
  verify_intercept_high: {
    id: "verify_intercept_high",
    accuracyRate: 0.945,
    availabilityRate: 0.78,
    verifyRequestRate: 0.58,
    verifyMatchRate: 0.84,
    orderRequestRate: 0.66,
    orderSuccessRate: 0.94,
    latency: { base: 380, jitter: 200, spikeProbability: 0.06, spikeFactor: 3 },
    noiseEventRate: 0.07,
  },
  latency_spike: {
    id: "latency_spike",
    accuracyRate: 0.975,
    availabilityRate: 0.8,
    verifyRequestRate: 0.52,
    verifyMatchRate: 0.95,
    orderRequestRate: 0.68,
    orderSuccessRate: 0.93,
    latency: {
      base: 900,
      jitter: 700,
      spikeProbability: 0.2,
      spikeFactor: 4.5,
    },
    noiseEventRate: 0.09,
  },
};

/** 演示供应商目录：固定编码，方便联调时复现同一批数据 */
export interface DemoSupplierEntry {
  code: string;
  name: string;
  category: string;
  persona?: DemoPersona;
}

const DEMO_SUPPLIERS: DemoSupplierEntry[] = [
  {
    code: "HTL-1001",
    name: "演示供应商 A（脱敏）",
    category: "国内高星酒店直连",
    persona: "normal",
  },
  {
    code: "HTL-2002",
    name: "演示供应商 B（脱敏）",
    category: "海外酒店批发商",
    persona: "verify_intercept_high",
  },
  {
    code: "HTL-3003",
    name: "演示供应商 C（脱敏）",
    category: "国内连锁集团直连",
    persona: "latency_spike",
  },
  {
    code: "HTL-9009",
    name: "演示供应商 D（窗口内无数据）",
    category: "未接入渠道",
  },
];

/** 无任何记录的供应商编码，用于验证空状态链路 */
const EMPTY_SUPPLIER_CODE = "HTL-9009";

/** 列出演示供应商，供筛选栏下拉与联调使用 */
export function listDemoSuppliers(): DemoSupplierEntry[] {
  return DEMO_SUPPLIERS.map((entry) => ({ ...entry }));
}

/** 解析供应商编码对应的画像：目录内取登记值，目录外按编码散列稳定分派 */
export function resolveDemoPersona(supplierCode: string): DemoPersona | null {
  const trimmed = supplierCode.trim();
  if (trimmed === EMPTY_SUPPLIER_CODE) return null;

  const known = DEMO_SUPPLIERS.find((entry) => entry.code === trimmed);
  if (known?.persona) return known.persona;

  const personas = Object.keys(PERSONA_PROFILES) as DemoPersona[];
  return personas[hashSeed(trimmed) % personas.length];
}

/** 失败与不准原因目录：阶段 + 归属方 + 权重（权重仅用于演示分布形态） */
interface DemoErrorSpec {
  stage: FailureStage;
  code: string;
  label: string;
  party: OwnershipParty;
  weight: number;
  /** 平均处置时长区间（小时） */
  resolutionHours: [number, number];
}

const DEMO_ERROR_SPECS: DemoErrorSpec[] = [
  // 查价阶段
  {
    stage: "search",
    code: "PRICE_MISMATCH",
    label: "报价与实际成交价不一致",
    party: "supplier",
    weight: 5,
    resolutionHours: [8, 72],
  },
  {
    stage: "search",
    code: "GHOST_AVAILABILITY",
    label: "返回有房但实际不可订",
    party: "supplier",
    weight: 4,
    resolutionHours: [12, 96],
  },
  {
    stage: "search",
    code: "SEARCH_TIMEOUT",
    label: "查价响应超时",
    party: "supplier",
    weight: 3,
    resolutionHours: [4, 48],
  },
  {
    stage: "search",
    code: "CACHE_STALE",
    label: "我方缓存过期策略未及时刷新",
    party: "platform",
    weight: 3,
    resolutionHours: [2, 24],
  },
  {
    stage: "search",
    code: "PARAM_INVALID",
    label: "我方下发查询参数异常",
    party: "platform",
    weight: 2,
    resolutionHours: [2, 12],
  },
  {
    stage: "search",
    code: "SEARCH_PENDING",
    label: "查价异常待联合排查",
    party: "pending",
    weight: 2,
    resolutionHours: [24, 168],
  },
  // 验价阶段
  {
    stage: "price_verify",
    code: "VERIFY_PRICE_UP",
    label: "验价价格上浮超出允许区间",
    party: "supplier",
    weight: 6,
    resolutionHours: [8, 72],
  },
  {
    stage: "price_verify",
    code: "VERIFY_SOLD_OUT",
    label: "验价时库存已售罄",
    party: "supplier",
    weight: 5,
    resolutionHours: [12, 96],
  },
  {
    stage: "price_verify",
    code: "VERIFY_TIMEOUT",
    label: "验价接口超时",
    party: "supplier",
    weight: 3,
    resolutionHours: [4, 48],
  },
  {
    stage: "price_verify",
    code: "SESSION_EXPIRED",
    label: "我方会话过期未续期导致验价失败",
    party: "platform",
    weight: 3,
    resolutionHours: [2, 24],
  },
  {
    stage: "price_verify",
    code: "VERIFY_PENDING",
    label: "验价拦截原因待联合排查",
    party: "pending",
    weight: 3,
    resolutionHours: [24, 168],
  },
  // 下单阶段
  {
    stage: "order",
    code: "ORDER_REJECTED",
    label: "供应商拒单",
    party: "supplier",
    weight: 5,
    resolutionHours: [12, 120],
  },
  {
    stage: "order",
    code: "ORDER_TIMEOUT",
    label: "出单超时未返回订单号",
    party: "supplier",
    weight: 3,
    resolutionHours: [8, 72],
  },
  {
    stage: "order",
    code: "PAYMENT_GATEWAY_FAIL",
    label: "我方支付通道异常",
    party: "platform",
    weight: 3,
    resolutionHours: [2, 24],
  },
  {
    stage: "order",
    code: "ORDER_PENDING",
    label: "出单失败原因待联合排查",
    party: "pending",
    weight: 2,
    resolutionHours: [24, 168],
  },
];

const SPECS_BY_STAGE: Record<FailureStage, DemoErrorSpec[]> = {
  search: DEMO_ERROR_SPECS.filter((s) => s.stage === "search"),
  price_verify: DEMO_ERROR_SPECS.filter((s) => s.stage === "price_verify"),
  order: DEMO_ERROR_SPECS.filter((s) => s.stage === "order"),
};

/** 按权重抽取错误分类（权重和为 0 时回退到首条，保证确定性） */
function pickWeightedSpec(
  random: SeededRandom,
  specs: DemoErrorSpec[],
): DemoErrorSpec {
  const totalWeight = specs.reduce((acc, spec) => acc + spec.weight, 0);
  if (totalWeight <= 0) return specs[0];

  let cursor = random.next() * totalWeight;
  for (const spec of specs) {
    cursor -= spec.weight;
    if (cursor <= 0) return spec;
  }
  return specs[specs.length - 1];
}

/** 演示数据规模：按窗口天数缩放，避免长窗口生成过多记录 */
export function scaleCount(days: number, base: number, cap: number): number {
  return Math.min(cap, Math.max(base, Math.round((days / 30) * base)));
}

/** 枚举窗口内每一天（闭区间） */
export function enumerateDates(window: TimeWindow): string[] {
  const dates: string[] = [];
  const start = new Date(`${window.start}T00:00:00Z`);
  const end = new Date(`${window.end}T00:00:00Z`);

  // 上限保护，避免异常窗口导致长循环
  const maxDays = 2000;

  for (
    let cursor = start, guard = 0;
    cursor <= end && guard < maxDays;
    cursor = new Date(cursor.getTime() + 86_400_000), guard += 1
  ) {
    dates.push(cursor.toISOString().slice(0, 10));
  }
  return dates;
}

/** 生成一条失败/不准事件记录 */
function buildFailureEvent(
  supplierCode: string,
  occurredOn: string,
  sessionRef: string,
  spec: DemoErrorSpec,
  random: SeededRandom,
  origin: NormalizedRecord["origin"],
  sequence: number,
): NormalizedRecord {
  return {
    kind: "failure_event",
    supplierCode,
    occurredOn,
    refNo: `${sessionRef}-E${sequence}`,
    fields: {
      total: 1,
      failed: 1,
      hours: random.int(spec.resolutionHours[0], spec.resolutionHours[1]),
    },
    dimensions: {
      stage: spec.stage,
      errorCode: spec.code,
      errorLabel: spec.label,
      ownershipParty: spec.party,
      sessionRef,
    },
    origin,
  };
}

/** 生成一次查价的响应耗时（毫秒） */
function buildLatencyMs(
  random: SeededRandom,
  latency: PersonaProfile["latency"],
): number {
  const base = latency.base + random.float(-0.35, 1) * latency.jitter;
  const spiked = random.next() < latency.spikeProbability;
  const value = spiked ? base * latency.spikeFactor : base;
  return Math.max(40, Math.round(value));
}

/**
 * 生成一份完整的演示明细数据集（会话级链路）。
 *
 * 每个会话最多产生 4 类记录：
 *   search_request（必有）→ price_verify（仅有效有房且用户继续时）
 *   → order_request（仅验价通过且提交下单时）→ failure_event（失败/不准时）
 */
export function generateDemoRecords(
  supplierCode: string,
  window: TimeWindow,
): NormalizedRecord[] {
  const persona = resolveDemoPersona(supplierCode);
  if (!persona) return [];

  const profile = PERSONA_PROFILES[persona];
  const seed = hashSeed(`${supplierCode}|${window.start}|${window.end}`);
  const random = createSeededRandom(seed);
  const origin = createDemoOrigin(`${window.end}T00:00:00.000Z`);
  const dates = enumerateDates(window);

  if (dates.length === 0) return [];

  const records: NormalizedRecord[] = [];
  const sessionCount = scaleCount(dates.length, 60, 600);
  let failureSequence = 0;

  for (let index = 0; index < sessionCount; index += 1) {
    const occurredOn = random.pick(dates);
    const sessionRef = `SES-DEMO-${String(index + 1).padStart(6, "0")}`;
    const hotelId = `HTLDEMO-${random.int(1, 240)}`;
    const nights = random.int(1, 5);

    // 1. 查价请求（漏斗首阶段）
    const hasAvailability = random.next() < profile.availabilityRate;
    const accurate = random.next() < profile.accuracyRate;

    records.push({
      kind: "search_request",
      supplierCode,
      occurredOn,
      refNo: sessionRef,
      fields: {
        total: 1,
        passed: hasAvailability ? 1 : 0,
        failed: hasAvailability ? 0 : 1,
        quantity: nights,
        ms: buildLatencyMs(random, profile.latency),
      },
      dimensions: {
        stage: "search",
        hasAvailability: hasAvailability ? "Y" : "N",
        accurate: accurate ? "Y" : "N",
        hotelId,
        sessionRef,
      },
      origin,
    });

    // 报价不准：登记一条查价阶段的不准原因
    if (!accurate) {
      failureSequence += 1;
      records.push(
        buildFailureEvent(
          supplierCode,
          occurredOn,
          sessionRef,
          pickWeightedSpec(random, SPECS_BY_STAGE.search),
          random,
          origin,
          failureSequence,
        ),
      );
    }

    if (!hasAvailability) continue;

    // 2. 验价请求（仅在有效有房后可能发生）
    if (random.next() >= profile.verifyRequestRate) continue;

    const matched = random.next() < profile.verifyMatchRate;
    records.push({
      kind: "price_verify",
      supplierCode,
      occurredOn,
      refNo: sessionRef,
      fields: {
        total: 1,
        passed: matched ? 1 : 0,
        failed: matched ? 0 : 1,
        ms: buildLatencyMs(random, profile.latency),
      },
      dimensions: {
        stage: "price_verify",
        matched: matched ? "Y" : "N",
        hotelId,
        sessionRef,
      },
      origin,
    });

    if (!matched) {
      failureSequence += 1;
      records.push(
        buildFailureEvent(
          supplierCode,
          occurredOn,
          sessionRef,
          pickWeightedSpec(random, SPECS_BY_STAGE.price_verify),
          random,
          origin,
          failureSequence,
        ),
      );
      continue;
    }

    // 3. 下单请求（仅在验价通过后可能发生）
    if (random.next() >= profile.orderRequestRate) continue;

    const success = random.next() < profile.orderSuccessRate;
    records.push({
      kind: "order_request",
      supplierCode,
      occurredOn,
      refNo: sessionRef,
      fields: {
        total: 1,
        passed: success ? 1 : 0,
        failed: success ? 0 : 1,
        quantity: nights,
        ms: buildLatencyMs(random, profile.latency),
      },
      dimensions: {
        stage: "order",
        success: success ? "Y" : "N",
        hotelId,
        sessionRef,
      },
      origin,
    });

    if (!success) {
      failureSequence += 1;
      records.push(
        buildFailureEvent(
          supplierCode,
          occurredOn,
          sessionRef,
          pickWeightedSpec(random, SPECS_BY_STAGE.order),
          random,
          origin,
          failureSequence,
        ),
      );
    }

    // 4. 与链路成败无关的噪声事件：保证归属方分布覆盖三方
    if (random.next() < profile.noiseEventRate) {
      const noiseStage = random.pick(
        Object.keys(SPECS_BY_STAGE) as FailureStage[],
      );
      const noiseSpecs = SPECS_BY_STAGE[noiseStage].filter(
        (spec) => spec.party !== "supplier",
      );
      if (noiseSpecs.length > 0) {
        failureSequence += 1;
        records.push(
          buildFailureEvent(
            supplierCode,
            occurredOn,
            sessionRef,
            pickWeightedSpec(random, noiseSpecs),
            random,
            origin,
            failureSequence,
          ),
        );
      }
    }
  }

  return records;
}

/** 演示供应商主档（脱敏占位，不含真实商家信息） */
export function generateDemoSupplierProfile(
  supplierCode: string,
): SupplierProfile {
  const random = createSeededRandom(hashSeed(`profile|${supplierCode}`));
  const persona = resolveDemoPersona(supplierCode);
  const entry = DEMO_SUPPLIERS.find((item) => item.code === supplierCode);
  const tiers = ["战略", "核心", "常规", "备选"] as const;

  return {
    code: supplierCode,
    name: entry?.name ?? `演示供应商 ${supplierCode}（脱敏）`,
    category:
      entry?.category ??
      random.pick(["国内高星酒店直连", "海外酒店批发商", "国内连锁集团直连"]),
    tier: random.pick(tiers),
    since: `${random.int(2018, 2025)}-${String(random.int(1, 12)).padStart(2, "0")}-01`,
    buyer: `分销运营-${random.int(1, 9)}`,
    ...(persona ? { persona: DEMO_PERSONA_LABELS[persona] } : {}),
    origin: createDemoOrigin(new Date(0).toISOString()),
  };
}

/** 演示数据支持的记录类型，供注册表声明能力 */
export const DEMO_RECORD_KINDS: NormalizedRecordKind[] = [
  "search_request",
  "price_verify",
  "order_request",
  "failure_event",
];
