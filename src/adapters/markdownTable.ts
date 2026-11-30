import type { Result, UnknownRecord } from "@/types";

/**
 * Markdown 表格解析器（sql_query MCP 专用）。
 *
 * 为什么需要它：sql_query 网关把查询结果渲染成 **Markdown 文本**放在
 * `content[0].text`，而不是结构化 JSON。实测返回形如：
 *
 *   查询结果（1 行，耗时 32ms）：
 *
 *   | SupplierID | 总请求数 | 准确数 | 问题数 | 准确率% | 独立Session数 | 涉及机构号数 |
 *   | --- | --- | --- | --- | --- | --- | --- |
 *   | 1589 | 446 | 367 | 79 | 82.29 | 446 | 44 |
 *
 *   共 1 条记录
 *   已脱敏字段: password, secret, token, idCard, phone
 *
 * 三个坑必须在解析层兜住，否则会把"网关换了文案"误报成"供应商没数据"：
 * 1. 行尾混用 `\n` 与 `\r\n`（框定行是 `\n`，表格行是 `\r\n`）；
 * 2. 表格上下有中文框定文案，且会随网关版本变化 ⇒ 按"连续的 `|` 行"定位，
 *    不依赖任何固定文案；
 * 3. 结果可能被静默截断（实测模板 8 在 200 行处硬截断且不报错），
 *    因此把 `共 N 条记录` 的声明行数解析出来交给调用方做一致性校验。
 *
 * 分层约束（SPEC.md §6）：本文件只做"文本 → 行对象"的清洗，
 * 不做任何业务聚合与比率计算；解析失败返回 Result，不抛业务异常。
 */

/** 单元格空值的常见写法，一律视为"无值"而不是 0 */
const NULL_TOKENS = new Set([
  "",
  "null",
  "none",
  "nil",
  "-",
  "--",
  "n/a",
  "na",
]);

/** 解析结果 */
export interface MarkdownTable {
  /** 表头（已去空格），顺序与源一致 */
  headers: string[];
  /** 行对象：表头 → 单元格原始字符串（已 trim，未做类型转换） */
  rows: UnknownRecord[];
  /** 框定文案 `共 N 条记录` 声明的行数；无法解析时为 null */
  declaredRowCount: number | null;
  /** 框定文案 `查询结果（N 行…）` 声明的行数；无法解析时为 null */
  headerRowCount: number | null;
}

/** 判断是否表格行：以 `|` 开头（允许前置空格） */
function isTableLine(line: string): boolean {
  return line.trimStart().startsWith("|");
}

/** 判断是否分隔行：`| --- | --- |` 或 `|:---|---:|` 之类 */
function isSeparatorLine(cells: string[]): boolean {
  if (cells.length === 0) return false;
  return cells.every((cell) =>
    /^:?-{2,}:?$/.test(cell.replace(/\s/g, "")),
  );
}

/** 拆分一行表格：去掉首尾管道符后按 `|` 切分 */
function splitRow(line: string): string[] {
  const trimmed = line.trim();
  // 去掉首尾的管道符，避免切出两个空字符串
  const body = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  return body.split("|").map((cell) => cell.trim());
}

/** 从框定文案里解析声明行数（`共 12 条记录`） */
function readDeclaredCount(lines: string[]): number | null {
  for (const line of lines) {
    const match = /共\s*([\d,]+)\s*条记录/.exec(line);
    if (match) {
      const value = Number(match[1].replace(/,/g, ""));
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

/** 从表头框定文案解析行数（`查询结果（12 行，耗时 5ms）：`） */
function readHeaderCount(lines: string[]): number | null {
  for (const line of lines) {
    const match = /查询结果（\s*([\d,]+)\s*行/.exec(line);
    if (match) {
      const value = Number(match[1].replace(/,/g, ""));
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

/**
 * 解析 Markdown 表格文本。
 *
 * 失败一律返回 `invalid_payload`（带具体原因），由调用方映射为降级，
 * 不抛异常、不返回空表冒充"查询无结果"。
 */
export function parseMarkdownTable(text: unknown): Result<MarkdownTable> {
  if (typeof text !== "string" || text.trim() === "") {
    return {
      ok: false,
      error: {
        code: "invalid_payload",
        message: "MCP 返回内容为空，无法解析 Markdown 表格",
        source: "sql_query",
      },
    };
  }

  // 行尾混用 \n 与 \r\n，统一按 /\r?\n/ 切分
  const lines = text.split(/\r?\n/);
  const tableLines = lines.filter(isTableLine);

  if (tableLines.length < 2) {
    // 网关可能返回纯文本错误说明（如权限不足），原样带出便于排查
    const hint = lines
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .slice(0, 3)
      .join(" / ");
    return {
      ok: false,
      error: {
        code: "invalid_payload",
        message: `MCP 返回内容中未找到 Markdown 表格${hint ? `（首部：${hint}）` : ""}`,
        source: "sql_query",
      },
    };
  }

  const headers = splitRow(tableLines[0]);
  const bodyLines = tableLines.slice(1);

  // 分隔行可选：有些网关只返回表头 + 数据行
  const dataStart = isSeparatorLine(splitRow(bodyLines[0])) ? 1 : 0;
  const dataLines = bodyLines.slice(dataStart);

  const rows: UnknownRecord[] = dataLines.map((line) => {
    const cells = splitRow(line);
    const row: UnknownRecord = {};
    headers.forEach((header, index) => {
      row[header] = cells[index] ?? "";
    });
    return row;
  });

  return {
    ok: true,
    value: {
      headers,
      rows,
      declaredRowCount: readDeclaredCount(lines),
      headerRowCount: readHeaderCount(lines),
    },
  };
}

/**
 * 读取数值单元格。
 *
 * 源里的数字可能带千分位（`2,505,395`）、百分号（`82.29`）或空格，
 * 空值写法为 `NULL` / `-` / 空串。一律解析为 number，
 * **解析不出返回 null，绝不返回 0**（SPEC.md：null ≠ 0）。
 */
export function readNumericCell(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  if (NULL_TOKENS.has(trimmed.toLowerCase())) return null;

  const cleaned = trimmed.replace(/[,，%\s]/g, "");
  if (cleaned === "") return null;

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 读取 `yyyy-MM-dd HH:mm:ss` 形式的时间单元格，补上统计时区偏移。
 *
 * 为什么要显式补偏移：`normalizeDate` 对不带偏移的字符串走
 * `new Date(value)`，会按**运行主机的本地时区**解释；同一份数据在
 * UTC 主机与 UTC+8 主机上会归到不同的日历日，属于典型的口径漂移。
 * 实测 sql_query 的 `log_time` 已是 Asia/Shanghai 墙上时间
 * （max(log_time) ≈ NOW()，与 UTC_TIMESTAMP() 差 8 小时），故直接补 `+08:00`。
 *
 * 返回带偏移的 ISO 字符串；无法解析时返回 null。
 */
export function readDateTimeCell(
  value: unknown,
  utcOffset: string,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || NULL_TOKENS.has(trimmed.toLowerCase())) return null;

  const match =
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(trimmed);
  if (!match) return null;

  const [, year, month, day, hour, minute, second = "00"] = match;
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${utcOffset}`;
}

/** 纯日期单元格（`yyyy-MM-dd`），补零点与时区偏移后交给 normalizeDate */
export function readDateCell(
  value: unknown,
  utcOffset: string,
): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return readDateTimeCell(value, utcOffset);
  return `${match[1]}-${match[2]}-${match[3]}T00:00:00${utcOffset}`;
}
