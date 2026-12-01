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
  /**
   * 列数与表头不一致而被**丢弃**的行数。
   *
   * 为什么丢弃而不是补空：源列里存在未预期的分隔符（实测 `rate_record`
   * 这类 JSON 文本含 `|`）时，多切出的单元格会让整行**右移错位**，
   * 于是"总请求数"读到的是别的列的值——静默错账比缺一行危险得多。
   * 调用方据此判 degraded 并告警，绝不当作"该桶没有数据"。
   */
  mismatchedRowCount: number;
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

/**
 * 拆分一行表格：去掉首尾管道符后按 `|` 切分，**保留转义的 `\|`**。
 *
 * 为什么不能直接 `split("|")`：源会把单元格内容里的管道符转义成 `\|`
 * （实测 `rate_record` 列含 `Hotel: NoAvailableRoom \| RatePlan:…`），
 * 裸 split 会把它当成分隔符，多切一个单元格 ⇒ 整行右移错位，
 * 后面的数值列全部读到错的值。
 *
 * 实现：用负向后顾断言切分（`(?<!\\)\|`），再把 `\|` 还原为 `|`。
 */
function splitRow(line: string): string[] {
  const trimmed = line.trim();
  // 去掉首尾的管道符，避免切出两个空字符串（尾部的转义管道不算分隔符）
  const body = trimmed.replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return body
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, "|").trim());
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

  const rows: UnknownRecord[] = [];
  let mismatchedRowCount = 0;

  for (const line of dataLines) {
    const cells = splitRow(line);

    // 列数对不上 ⇒ 该行内容含未预期的分隔符，整行右移错位。
    // 丢弃并计数，交由调用方判 degraded；补空只会把错账藏起来。
    if (cells.length !== headers.length) {
      mismatchedRowCount += 1;
      continue;
    }

    const row: UnknownRecord = {};
    headers.forEach((header, index) => {
      row[header] = cells[index];
    });
    rows.push(row);
  }

  return {
    ok: true,
    value: {
      headers,
      rows,
      declaredRowCount: readDeclaredCount(lines),
      headerRowCount: readHeaderCount(lines),
      mismatchedRowCount,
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
 * 为什么正则允许非补零：实测同一网关的时间列存在**三种**形态——
 * `2026-11-23 00:18:07`（补零）、`2026-11-23 0:18:07`（小时非补零）、
 * `2026-12-15 0:00:00`（时分秒均非补零）。若正则要求 `\d{2}`，
 * 非补零行会**静默解析成 null**，趋势图上表现为凭空断点，
 * 而不是报错——这类缺陷最难排查。输出统一补零，保证归一化日期格式一致。
 *
 * 若源已自带时区偏移（`…Z` 或 `+08:00`），保留源值，不做二次补偏移。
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

  // 已带时区偏移的源值（Polar 混用 `…Z` 与 `+08:00`）：直接归一化后返回，
  // 再补一次偏移会得到 `2026-11-23T00:18:07+08:00+08:00` 这种非法串
  const withZone =
    /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.exec(
      trimmed,
    );
  if (withZone) {
    const [, y, mo, d, h, mi, s = "0", zone] = withZone;
    return `${y}-${pad2(mo)}-${pad2(d)}T${pad2(h)}:${pad2(mi)}:${pad2(s)}${normalizeZone(zone)}`;
  }

  const match =
    /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/.exec(
      trimmed,
    );
  if (!match) return null;

  const [, year, month, day, hour, minute, second = "00"] = match;
  return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}${utcOffset}`;
}

/** 补零到两位：`0` → `00`，`12` → `12`（非数字原样返回，交由上层判 null） */
function pad2(value: string): string {
  return /^\d{1,2}$/.test(value) ? value.padStart(2, "0") : value;
}

/** 归一时区偏移写法：`Z` 保留，`+0800` 补成 `+08:00` */
function normalizeZone(zone: string): string {
  if (zone === "Z") return "Z";
  if (zone.includes(":")) return zone;
  return `${zone.slice(0, 3)}:${zone.slice(3)}`;
}

/**
 * 纯日期单元格（`yyyy-MM-dd`），补零点与时区偏移后交给 normalizeDate。
 *
 * 与 `readDateTimeCell` 同样允许非补零（实测有 `2026-11-23`、`2026-12-3`
 * 混排），否则按日聚合的分片键会静默丢失。
 */
export function readDateCell(
  value: unknown,
  utcOffset: string,
): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value.trim());
  if (!match) return readDateTimeCell(value, utcOffset);
  return `${match[1]}-${pad2(match[2])}-${pad2(match[3])}T00:00:00${utcOffset}`;
}
