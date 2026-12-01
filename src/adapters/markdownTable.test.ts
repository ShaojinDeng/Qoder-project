import { describe, expect, it } from "vitest";
import {
  parseMarkdownTable,
  readNumericCell,
  readDateTimeCell,
  readDateCell,
} from "./markdownTable";

describe("parseMarkdownTable", () => {
  it("提取表头与行数据", () => {
    const text = `查询结果（1 行，耗时 32ms）：

| SupplierID | 总请求数 | 准确数 | 问题数 | 准确率% |
| --- | --- | --- | --- | --- |
| 1589 | 446 | 367 | 79 | 82.29 |

共 1 条记录`;

    const result = parseMarkdownTable(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.headers).toEqual([
      "SupplierID",
      "总请求数",
      "准确数",
      "问题数",
      "准确率%",
    ]);
    expect(result.value.rows).toHaveLength(1);
    expect(result.value.rows[0]).toEqual({
      SupplierID: "1589",
      总请求数: "446",
      准确数: "367",
      问题数: "79",
      "准确率%": "82.29",
    });
    expect(result.value.declaredRowCount).toBe(1);
    expect(result.value.headerRowCount).toBe(1);
  });

  it("处理多行数据", () => {
    const text = `| 时间段 | 总请求数 | 准确数 |
| --- | --- | --- |
| 2026-11-23T00:00:00 | 100 | 80 |
| 2026-11-23T01:00:00 | 150 | 120 |
| 2026-11-23T02:00:00 | 200 | 160 |

共 3 条记录`;

    const result = parseMarkdownTable(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.rows).toHaveLength(3);
    expect(result.value.declaredRowCount).toBe(3);
  });

  it("混排 \\r\\n 换行仍可解析", () => {
    const text = "| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\n| 3 | 4 |";
    const result = parseMarkdownTable(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows).toHaveLength(2);
  });

  it("表格前后有说明文字仍可定位表格", () => {
    const text = `这是查询结果说明：

查询结果（2 行，耗时 15ms）：

| ID | 数值 |
| --- | --- |
| 1 | 100 |
| 2 | 200 |

共 2 条记录
已脱敏字段: password, secret`;

    const result = parseMarkdownTable(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows).toHaveLength(2);
    expect(result.value.declaredRowCount).toBe(2);
    expect(result.value.headerRowCount).toBe(2);
  });

  it("非表格文本返回 invalid_payload", () => {
    const result = parseMarkdownTable("这不是表格，只是普通文本");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("invalid_payload");
    expect(result.error.message).toContain("未找到 Markdown 表格");
  });

  it("空字符串返回 invalid_payload", () => {
    expect(parseMarkdownTable("").ok).toBe(false);
    expect(parseMarkdownTable("   ").ok).toBe(false);
  });

  it("无分隔行仍可解析（表头 + 数据行）", () => {
    const text = "| A | B |\n| 1 | 2 |";
    const result = parseMarkdownTable(text);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows).toHaveLength(1);
  });
});

describe("readNumericCell", () => {
  it("解析普通整数与浮点数", () => {
    expect(readNumericCell("446")).toBe(446);
    expect(readNumericCell("82.29")).toBe(82.29);
  });

  it("解析千分位数字", () => {
    expect(readNumericCell("2,505,395")).toBe(2505395);
    expect(readNumericCell("1,234.56")).toBe(1234.56);
  });

  it("解析带百分号的数字（去掉 % 符号）", () => {
    expect(readNumericCell("82.29%")).toBe(82.29);
    expect(readNumericCell(" 95.5 % ")).toBe(95.5);
  });

  it("NULL / - / 空值返回 null，绝不返回 0", () => {
    expect(readNumericCell("NULL")).toBeNull();
    expect(readNumericCell("null")).toBeNull();
    expect(readNumericCell("None")).toBeNull();
    expect(readNumericCell("-")).toBeNull();
    expect(readNumericCell("--")).toBeNull();
    expect(readNumericCell("")).toBeNull();
    expect(readNumericCell("n/a")).toBeNull();
    expect(readNumericCell("NA")).toBeNull();
  });

  it("number 类型直接返回（有限值）", () => {
    expect(readNumericCell(42)).toBe(42);
    expect(readNumericCell(3.14)).toBe(3.14);
  });

  it("NaN / Infinity 返回 null", () => {
    expect(readNumericCell(NaN)).toBeNull();
    expect(readNumericCell(Infinity)).toBeNull();
  });

  it("非数字字符串返回 null", () => {
    expect(readNumericCell("abc")).toBeNull();
    expect(readNumericCell("12a")).toBeNull();
  });

  it("非 string/number 类型返回 null", () => {
    expect(readNumericCell(null)).toBeNull();
    expect(readNumericCell(undefined)).toBeNull();
    expect(readNumericCell({})).toBeNull();
  });
});

describe("readDateTimeCell", () => {
  it("补时区偏移：yyyy-MM-dd HH:mm:ss -> ISO 带 +08:00", () => {
    expect(readDateTimeCell("2026-11-23 14:30:00", "+08:00")).toBe(
      "2026-11-23T14:30:00+08:00",
    );
  });

  it("支持 T 分隔符", () => {
    expect(readDateTimeCell("2026-11-23T14:30:00", "+08:00")).toBe(
      "2026-11-23T14:30:00+08:00",
    );
  });

  it("秒数可选", () => {
    expect(readDateTimeCell("2026-11-23 14:30", "+08:00")).toBe(
      "2026-11-23T14:30:00+08:00",
    );
  });

  it("畸形值返回 null", () => {
    expect(readDateTimeCell("not-a-date", "+08:00")).toBeNull();
    expect(readDateTimeCell("2026/11/23", "+08:00")).toBeNull();
    expect(readDateTimeCell("", "+08:00")).toBeNull();
    expect(readDateTimeCell("NULL", "+08:00")).toBeNull();
  });

  it("非字符串返回 null", () => {
    expect(readDateTimeCell(12345, "+08:00")).toBeNull();
    expect(readDateTimeCell(null, "+08:00")).toBeNull();
  });
});

describe("readDateCell", () => {
  it("纯日期补零点与时区", () => {
    expect(readDateCell("2026-11-23", "+08:00")).toBe(
      "2026-11-23T00:00:00+08:00",
    );
  });

  it("带时间的日期回退到 readDateTimeCell", () => {
    expect(readDateCell("2026-11-23 14:30:00", "+08:00")).toBe(
      "2026-11-23T14:30:00+08:00",
    );
  });

  it("畸形值返回 null", () => {
    expect(readDateCell("invalid", "+08:00")).toBeNull();
  });
});
