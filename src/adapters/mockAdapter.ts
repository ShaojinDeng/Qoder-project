import type {
  AdapterError,
  McpToolDescriptor,
  NormalizedRecord,
  Result,
  SourceFetchResult,
  SupplierDataAdapter,
  SupplierQuery,
} from "@/types";
import { ALL_METRIC_IDS } from "./metricDefinitions";
import { createDemoOrigin, DEMO_DATA_TAG } from "./demo";
import {
  DEMO_RECORD_KINDS,
  generateDemoRecords,
  generateDemoSupplierProfile,
} from "./demoData";

/**
 * 演示数据适配器（mock_local）。
 *
 * 用途：在后端/Qwen MCP 接线前，让前端能完整跑通
 * "取数 → 归一化 → 确定性聚合 → 渲染 → 导出报告" 全链路。
 * 产出的每条记录都带 demo origin，UI 与报告必须显示 [演示数据]。
 */

export const MOCK_TOOL_DESCRIPTOR: McpToolDescriptor = {
  sourceId: "mock_local",
  server: "mock",
  tool: "local.demo_dataset",
  description:
    "本地演示数据集，覆盖酒店分销链路（查价 / 验价 / 下单 / 失败归因）明细",
  domains: ["quality", "conversion", "performance", "service", "risk"],
  providesMetrics: [...ALL_METRIC_IDS],
  // 演示数据集覆盖全链路四类记录，故声明全部 kind
  producesKinds: [...DEMO_RECORD_KINDS],
  schemaVersion: "demo",
  available: true,
};

export class MockSupplierAdapter implements SupplierDataAdapter {
  readonly descriptor: McpToolDescriptor = MOCK_TOOL_DESCRIPTOR;

  async probe(): Promise<boolean> {
    return true;
  }

  async fetch(query: SupplierQuery): Promise<Result<SourceFetchResult>> {
    if (!query.supplierCode.trim()) {
      const error: AdapterError = {
        code: "supplier_not_found",
        message: "供应商编码为空",
        source: this.descriptor.sourceId,
      };
      return { ok: false, error };
    }

    try {
      const records: NormalizedRecord[] = generateDemoRecords(
        query.supplierCode,
        query.window,
      );

      if (records.length === 0) {
        const error: AdapterError = {
          code: "empty_result",
          message: `${DEMO_DATA_TAG} 时间窗口内没有可生成的演示记录`,
          source: this.descriptor.sourceId,
        };
        return { ok: false, error };
      }

      // fetchedAt 由窗口派生，保证同一查询参数产出完全一致的数据集
      const origin = createDemoOrigin(`${query.window.end}T00:00:00.000Z`);

      const result: SourceFetchResult = {
        tool: this.descriptor,
        status: "ok",
        records,
        stats: {
          received: records.length,
          accepted: records.length,
          rejected: 0,
          cleanups: 0,
        },
        origin,
      };

      return { ok: true, value: result };
    } catch (cause) {
      const error: AdapterError = {
        code: "unknown",
        message: "演示数据生成失败",
        source: this.descriptor.sourceId,
        cause,
      };
      return { ok: false, error };
    }
  }
}

/** 演示模式下的供应商主档 */
export function fetchDemoSupplierProfile(supplierCode: string) {
  return generateDemoSupplierProfile(supplierCode);
}

export { DEMO_RECORD_KINDS };
