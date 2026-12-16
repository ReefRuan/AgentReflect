"""SQLite-backed analysis for large typed frame tables.

The public entry point is :func:`transform_large`.  It accepts the same frame
and transform specification as :func:`frame_transform.transform` for frames of
up to 250,000 rows.  Validation reuses ``frame_transform`` in chunks; row data
lives only in a fresh in-memory SQLite connection.  SQL text is assembled from
fixed internal column/alias names and whitelisted operators, while all row and
filter values are bound as parameters.  Rejected input raises ``ValueError``
without echoing caller values.
"""

import math
import sqlite3

import frame_transform as _frame_transform

__all__ = ["transform_large"]

_MAX_ROWS = 250_000
_VALIDATION_CHUNK_ROWS = 4_096
_LOAD_CHUNK_ROWS = 64
_BASE_OPERATION_BUDGET = _frame_transform._MAX_OPERATIONS
_OPERATION_BUDGET_PER_ROW = (
    _frame_transform._MAX_OPERATIONS // _frame_transform._MAX_ROWS
)
_GROUP_FETCH_LIMIT = _frame_transform._MAX_GROUPS + 1
_INT64_MIN = -(1 << 63)
_INT64_MAX = (1 << 63) - 1


class _NeedFallback(Exception):
    """Internal signal for a SQLite arithmetic/encoding edge case."""


class _SumAggregate:
    """Python-semantics SUM avoiding SQLite's integer/compensated-sum edges."""

    __slots__ = ("_total", "_count", "_overflow")

    def __init__(self):
        self._total = 0
        self._count = 0
        self._overflow = False

    def step(self, value):
        if value is None or self._overflow:
            return
        try:
            total = self._total + value
        except OverflowError:
            self._overflow = True
            return
        if type(total) is float and not math.isfinite(total):
            self._overflow = True
            return
        self._total = total
        self._count += 1

    def finalize(self):
        if self._count == 0:
            return None
        if self._overflow:
            return float("inf")
        total = self._total
        if type(total) is int:
            if total < _INT64_MIN or total > _INT64_MAX:
                return float("inf")
            return total
        return total


class _AvgAggregate:
    """Python-semantics AVG (exact integer accumulation before division)."""

    __slots__ = ("_total", "_count", "_overflow")

    def __init__(self):
        self._total = 0
        self._count = 0
        self._overflow = False

    def step(self, value):
        if value is None or self._overflow:
            return
        try:
            total = self._total + value
        except OverflowError:
            self._overflow = True
            return
        if type(total) is float and not math.isfinite(total):
            self._overflow = True
            return
        self._total = total
        self._count += 1

    def finalize(self):
        if self._count == 0:
            return None
        if self._overflow:
            return float("inf")
        try:
            value = self._total / self._count
        except OverflowError:
            return float("inf")
        if type(value) is float and not math.isfinite(value):
            return float("inf")
        return value


def _reject(message):
    raise ValueError(message)


def _validate_large_frame(frame):
    if not isinstance(frame, dict):
        _reject("frame must be an object")
    if "fields" not in frame or "rows" not in frame:
        _reject("frame requires fields and rows")
    raw_fields = frame["fields"]
    rows = frame["rows"]
    if not isinstance(raw_fields, list):
        _reject("frame fields must be a list")
    if not isinstance(rows, list):
        _reject("frame rows must be a list")
    if len(rows) > _MAX_ROWS:
        _reject("frame has too many rows")
    field_types = _frame_transform._validate_frame(
        {"fields": raw_fields, "rows": []}
    )
    return raw_fields, rows, field_types


def _validate_row_chunks(raw_fields, rows):
    for start in range(0, len(rows), _VALIDATION_CHUNK_ROWS):
        chunk = rows[start : start + _VALIDATION_CHUNK_ROWS]
        _frame_transform._validate_frame({"fields": raw_fields, "rows": chunk})


def _check_operation_scale(row_count, field_types, options):
    work = row_count * (
        len(field_types)
        + len(options["where"])
        + len(options["group_by"])
        + len(options["metrics"])
        + len(options["order_by"])
        + 1
    )
    max_operations = max(
        _BASE_OPERATION_BUDGET,
        row_count * _OPERATION_BUDGET_PER_ROW,
    )
    if work > max_operations:
        _reject("operation scale limit exceeded")


def _decode_field(field_type, value):
    if value is None:
        return None
    if field_type == "boolean":
        return bool(value)
    return value


def _decode_metric(metric, value):
    if value is None:
        return None
    op = metric["op"]
    if op in ("count", "count_distinct"):
        if type(value) is not int:
            raise _NeedFallback()
        return value
    if op in ("sum", "avg"):
        if type(value) is float and not math.isfinite(value):
            raise _NeedFallback()
        if op == "avg":
            if type(value) is not float:
                raise _NeedFallback()
            return value
        output_type = metric["type"]
        if output_type == "integer":
            if type(value) is not int:
                raise _NeedFallback()
        elif output_type == "number":
            if type(value) not in (int, float):
                raise _NeedFallback()
        else:  # pragma: no cover - guarded by validation
            raise _NeedFallback()
        return value
    if op in ("min", "max"):
        return _decode_field(metric["type"], value)
    raise _NeedFallback()  # pragma: no cover - guarded by validation


def _metric_expression(metric, field_to_column):
    op = metric["op"]
    field = metric["field"]
    if op == "count":
        if field is None:
            return "COUNT(*)"
        return "COUNT(%s)" % field_to_column[field]
    column = field_to_column[field]
    if op == "count_distinct":
        return "COUNT(DISTINCT %s)" % column
    if op == "sum":
        return "_pd_sum(%s)" % column
    if op == "avg":
        return "_pd_avg(%s)" % column
    if op == "min":
        return "MIN(%s)" % column
    if op == "max":
        return "MAX(%s)" % column
    _reject("invalid metric operator")  # pragma: no cover - validated earlier


def _build_where(options, field_to_column):
    clauses = []
    params = []
    for field, op, expected in options["where"]:
        column = field_to_column[field]
        if op == "is_null":
            clauses.append(
                column + (" IS NULL" if expected else " IS NOT NULL")
            )
        elif op == "eq":
            clauses.append(column + " = ?")
            params.append(expected)
        elif op == "ne":
            clauses.append(column + " != ?")
            params.append(expected)
        elif op == "gt":
            clauses.append(column + " > ?")
            params.append(expected)
        elif op == "gte":
            clauses.append(column + " >= ?")
            params.append(expected)
        elif op == "lt":
            clauses.append(column + " < ?")
            params.append(expected)
        elif op == "lte":
            clauses.append(column + " <= ?")
            params.append(expected)
        elif op == "in":
            if not expected:
                clauses.append("0")
            else:
                clauses.append(
                    column
                    + " IN ("
                    + ", ".join("?" for _ in expected)
                    + ")"
                )
                params.extend(expected)
        else:  # pragma: no cover - validated earlier
            _reject("where condition has an invalid operator")
    if clauses:
        return " WHERE " + " AND ".join(clauses), params
    return "", params


def _plain_order_sql(order_by, field_to_column):
    parts = []
    for field, desc in order_by:
        column = field_to_column[field]
        parts.append("(%s IS NULL) ASC" % column)
        parts.append("%s %s" % (column, "DESC" if desc else "ASC"))
    parts.append('"_ord" ASC')
    return " ORDER BY " + ", ".join(parts)


def _fields_copy(options):
    return [dict(field) for field in options["fields"]]


def _result(options, page, total, next_offset):
    return {
        "fields": _fields_copy(options),
        "rows": page,
        "total": total,
        "next_offset": next_offset,
    }


def _query_plain(
    conn, options, field_names, field_types, field_to_column, where_sql, params
):
    total = conn.execute(
        'SELECT COUNT(*) FROM "data"' + where_sql, params
    ).fetchone()[0]
    offset = options["offset"]
    limit = options["limit"]
    names = (
        options["select"]
        if options["select"] is not None
        else list(field_names)
    )
    if offset >= total:
        page = []
    elif not names:
        page = [{} for _ in range(min(limit, total - offset))]
    else:
        selected_columns = [field_to_column[name] for name in names]
        selected_types = [field_types[name] for name in names]
        sql = (
            "SELECT "
            + ", ".join(selected_columns)
            + ' FROM "data"'
            + where_sql
            + _plain_order_sql(options["order_by"], field_to_column)
            + " LIMIT ? OFFSET ?"
        )
        fetched = conn.execute(
            sql, list(params) + [limit, offset]
        ).fetchall()
        page = [
            {
                name: _decode_field(selected_types[index], values[index])
                for index, name in enumerate(names)
            }
            for values in fetched
        ]
    consumed = offset + len(page)
    next_offset = consumed if consumed < total else None
    return _result(options, page, total, next_offset)


def _query_global(
    conn, options, field_to_column, where_sql, params
):
    metrics = options["metrics"]
    select_parts = []
    for index, metric in enumerate(metrics):
        select_parts.append(
            '%s AS "m%d"'
            % (_metric_expression(metric, field_to_column), index)
        )
    sql = (
        "SELECT "
        + ", ".join(select_parts)
        + ' FROM "data"'
        + where_sql
    )
    raw = conn.execute(sql, params).fetchone()
    values = {}
    for index, metric in enumerate(metrics):
        values[metric["as"]] = _decode_metric(metric, raw[index])

    total = 1
    offset = options["offset"]
    if offset >= total:
        page = []
    else:
        names = (
            options["select"]
            if options["select"] is not None
            else [field["name"] for field in options["fields"]]
        )
        page = [{name: values[name] for name in names}]
    consumed = offset + len(page)
    next_offset = consumed if consumed < total else None
    return _result(options, page, total, next_offset)


def _query_grouped(
    conn, options, field_types, field_to_column, where_sql, params
):
    group_by = options["group_by"]
    metrics = options["metrics"]
    select_parts = []
    for index, name in enumerate(group_by):
        select_parts.append(
            '%s AS "k%d"' % (field_to_column[name], index)
        )
    for index, metric in enumerate(metrics):
        select_parts.append(
            '%s AS "m%d"'
            % (_metric_expression(metric, field_to_column), index)
        )
    select_parts.append('MIN("_ord") AS "_first"')
    inner = (
        "SELECT "
        + ", ".join(select_parts)
        + ' FROM "data"'
        + where_sql
        + " GROUP BY "
        + ", ".join(field_to_column[name] for name in group_by)
    )

    schema_expr = {}
    outer_columns = []
    for index, name in enumerate(group_by):
        expr = '"k%d"' % index
        schema_expr[name] = expr
        outer_columns.append(expr)
    for index, metric in enumerate(metrics):
        expr = '"m%d"' % index
        schema_expr[metric["as"]] = expr
        outer_columns.append(expr)

    order_parts = []
    for field, desc in options["order_by"]:
        expr = schema_expr[field]
        order_parts.append("(%s IS NULL) ASC" % expr)
        order_parts.append("%s %s" % (expr, "DESC" if desc else "ASC"))
    order_parts.append('"_first" ASC')
    outer_columns.append('"_first"')

    sql = (
        "SELECT "
        + ", ".join(outer_columns)
        + " FROM ("
        + inner
        + ") ORDER BY "
        + ", ".join(order_parts)
        + " LIMIT ?"
    )
    raw_rows = conn.execute(
        sql, list(params) + [_GROUP_FETCH_LIMIT]
    ).fetchall()
    if len(raw_rows) > _frame_transform._MAX_GROUPS:
        _reject("too many groups")

    group_types = [field_types[name] for name in group_by]
    decoded = []
    for raw in raw_rows:
        item = {}
        for index, name in enumerate(group_by):
            item[name] = _decode_field(group_types[index], raw[index])
        for index, metric in enumerate(metrics):
            item[metric["as"]] = _decode_metric(
                metric, raw[len(group_by) + index]
            )
        decoded.append(item)

    total = len(decoded)
    offset = options["offset"]
    limit = options["limit"]
    names = (
        options["select"]
        if options["select"] is not None
        else [field["name"] for field in options["fields"]]
    )
    if offset >= total:
        page = []
    else:
        end = offset + limit
        if end > total:
            end = total
        page = [
            {name: item[name] for name in names}
            for item in decoded[offset:end]
        ]
    consumed = offset + len(page)
    next_offset = consumed if consumed < total else None
    return _result(options, page, total, next_offset)


def _open_connection(field_count):
    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA temp_store = MEMORY")
    conn.create_aggregate("_pd_sum", 1, _SumAggregate)
    conn.create_aggregate("_pd_avg", 1, _AvgAggregate)
    definition = ['"_ord" INTEGER PRIMARY KEY']
    for index in range(field_count):
        definition.append('"c%d"' % index)
    conn.execute('CREATE TABLE "data" (' + ", ".join(definition) + ")")
    return conn


def _load_rows(conn, rows, field_names):
    # Retain source order, with a conservative 999-variable SQLite budget.
    width = len(field_names) + 1
    step = min(_LOAD_CHUNK_ROWS, 999 // width)
    slot = "(" + ",".join(["?"] * width) + ")"
    for start in range(0, len(rows), step):
        batch = rows[start : start + step]
        args = []
        for index, row in enumerate(batch, start):
            args.append(index)
            args.extend([row.get(name) for name in field_names])
        conn.execute("INSERT INTO data VALUES " + ",".join([slot] * len(batch)), args)
    conn.commit()


def _execute(conn, options, field_names, field_types):
    field_to_column = {
        name: '"c%d"' % index for index, name in enumerate(field_names)
    }
    where_sql, params = _build_where(options, field_to_column)
    if options["group_by"]:
        return _query_grouped(
            conn,
            options,
            field_types,
            field_to_column,
            where_sql,
            params,
        )
    if options["metrics"]:
        return _query_global(conn, options, field_to_column, where_sql, params)
    return _query_plain(
        conn,
        options,
        field_names,
        field_types,
        field_to_column,
        where_sql,
        params,
    )


def _python_reference(rows, options):
    conditions = options["where"]
    if conditions:
        filtered = []
        for row in rows:
            matched = True
            for field, op, expected in conditions:
                if not _frame_transform._matches(row.get(field), op, expected):
                    matched = False
                    break
            if matched:
                filtered.append(row)
    else:
        filtered = list(rows)

    aggregated = _frame_transform._aggregate(
        filtered, options["group_by"], options["metrics"]
    )
    ordered = _frame_transform._sort_rows(aggregated, options["order_by"])
    if options["select"] is None:
        names = [field["name"] for field in options["fields"]]
    else:
        names = options["select"]
    projected = [{name: row.get(name) for name in names} for row in ordered]

    total = len(projected)
    offset = options["offset"]
    limit = options["limit"]
    if offset >= total:
        page = []
    else:
        end = offset + limit
        if end > total:
            end = total
        page = projected[offset:end]
    consumed = offset + len(page)
    next_offset = consumed if consumed < total else None
    return _result(options, page, total, next_offset)


def _run(frame, spec):
    raw_fields, rows, field_types = _validate_large_frame(frame)
    options = _frame_transform._validate_spec(spec, field_types)
    _check_operation_scale(len(rows), field_types, options)
    _validate_row_chunks(raw_fields, rows)

    field_names = list(field_types.keys())
    conn = _open_connection(len(field_names))
    try:
        try:
            _load_rows(conn, rows, field_names)
            return _execute(conn, options, field_names, field_types)
        except _NeedFallback:
            return _python_reference(rows, options)
        except UnicodeError:
            return _python_reference(rows, options)
        except sqlite3.OperationalError as exc:
            if "integer overflow" in str(exc).lower():
                return _python_reference(rows, options)
            raise
    finally:
        conn.close()


def transform_large(frame, spec):
    """Transform a typed frame of up to 250,000 rows using in-memory SQLite.

    The result has the same shape and semantics as
    ``frame_transform.transform(frame, spec)``.  Invalid input raises only
    ``ValueError`` and never echoes cell values or caller strings.
    """
    try:
        return _run(frame, spec)
    except ValueError:
        raise
    except Exception:
        raise ValueError("large frame transform failed") from None
