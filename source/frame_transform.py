"""Dependency-free, server-side analysis for typed frame tables.

The only public entry point is :func:`transform`.  It never mutates ``frame``
or ``spec`` and reports every rejected input as ``ValueError`` without echoing
cell values or caller-supplied strings in the message.
"""

import math
from functools import cmp_to_key

__all__ = ["transform"]

_ALLOWED_FIELD_TYPES = frozenset(("integer", "number", "string", "boolean"))
_SPEC_KEYS = frozenset(
    ("where", "group_by", "metrics", "order_by", "select", "limit", "offset")
)
_WHERE_OPS = frozenset(("eq", "ne", "gt", "gte", "lt", "lte", "in", "is_null"))
_ORDERED_WHERE_OPS = frozenset(("gt", "gte", "lt", "lte"))
_METRIC_OPS = frozenset(("count", "sum", "avg", "min", "max", "count_distinct"))

# Explicit resource bounds keep untrusted specifications cheap to reject.
_MAX_FIELDS = 128
_MAX_ROWS = 10_000
_MAX_GROUPS = 5_000
_MAX_WHERE = 32
_MAX_GROUP_BY = 16
_MAX_METRICS = 32
_MAX_ORDER_BY = 16
_MAX_SELECT = 128
_MAX_IN_VALUES = 100
_MAX_OPERATIONS = 2_000_000
_MAX_NAME_LENGTH = 128
_MAX_STRING_LENGTH = 65_536
_MAX_ABS_INT = 10**18


def _reject(message):
    raise ValueError(message)


def _validate_literal(field_type, value):
    if value is None:
        _reject("comparison value must not be null")
    if field_type == "integer":
        if type(value) is not int or abs(value) > _MAX_ABS_INT:
            _reject("comparison value does not match field type")
    elif field_type == "number":
        if type(value) is int:
            if abs(value) > _MAX_ABS_INT:
                _reject("numeric value is out of bounds")
        elif type(value) is float:
            if not math.isfinite(value):
                _reject("numeric value must be finite")
        else:
            _reject("comparison value does not match field type")
    elif field_type == "string":
        if type(value) is not str or len(value) > _MAX_STRING_LENGTH:
            _reject("comparison value does not match field type")
    elif field_type == "boolean":
        if type(value) is not bool:
            _reject("comparison value does not match field type")


def _validate_cell(field_type, value):
    if value is None:
        return
    if field_type == "integer":
        if type(value) is not int or abs(value) > _MAX_ABS_INT:
            _reject("row value does not match field type")
    elif field_type == "number":
        if type(value) is int:
            if abs(value) > _MAX_ABS_INT:
                _reject("numeric value is out of bounds")
        elif type(value) is float:
            if not math.isfinite(value):
                _reject("numeric value must be finite")
        else:
            _reject("row value does not match field type")
    elif field_type == "string":
        if type(value) is not str or len(value) > _MAX_STRING_LENGTH:
            _reject("row value does not match field type")
    elif field_type == "boolean":
        if type(value) is not bool:
            _reject("row value does not match field type")


def _validate_frame(frame):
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
    if not raw_fields:
        _reject("frame requires at least one field")
    if len(raw_fields) > _MAX_FIELDS:
        _reject("frame has too many fields")
    if len(rows) > _MAX_ROWS:
        _reject("frame has too many rows")

    field_types = {}
    for field in raw_fields:
        if not isinstance(field, dict):
            _reject("field definition must be an object")
        name = field.get("name")
        field_type = field.get("type")
        if (
            type(name) is not str
            or not name
            or len(name) > _MAX_NAME_LENGTH
        ):
            _reject("invalid field name")
        if name in field_types:
            _reject("duplicate field name")
        if type(field_type) is not str or field_type not in _ALLOWED_FIELD_TYPES:
            _reject("invalid field type")
        field_types[name] = field_type

    known = frozenset(field_types)
    for row in rows:
        if not isinstance(row, dict):
            _reject("row must be an object")
        for key in row:
            if type(key) is not str or key not in known:
                _reject("row contains an unknown field")
        for name, field_type in field_types.items():
            if name in row:
                _validate_cell(field_type, row[name])
    return field_types


def _validate_where(raw, field_types):
    if not isinstance(raw, list):
        _reject("where must be a list")
    if len(raw) > _MAX_WHERE:
        _reject("where has too many conditions")
    conditions = []
    for item in raw:
        if not isinstance(item, dict):
            _reject("where condition must be an object")
        if set(item) != {"field", "op", "value"}:
            _reject("where condition has invalid keys")
        field = item["field"]
        op = item["op"]
        value = item["value"]
        if type(field) is not str or field not in field_types:
            _reject("where condition references an unknown field")
        if type(op) is not str or op not in _WHERE_OPS:
            _reject("where condition has an invalid operator")
        field_type = field_types[field]
        if op == "is_null":
            if type(value) is not bool:
                _reject("is_null requires a boolean value")
            normalized = value
        elif op == "in":
            if type(value) is not list:
                _reject("in requires a list value")
            if len(value) > _MAX_IN_VALUES:
                _reject("in has too many values")
            for literal in value:
                _validate_literal(field_type, literal)
            normalized = tuple(value)
        else:
            _validate_literal(field_type, value)
            if op in _ORDERED_WHERE_OPS and field_type == "boolean":
                _reject("ordered comparison is not valid for boolean fields")
            normalized = value
        conditions.append((field, op, normalized))
    return conditions


def _validate_group_by(raw, field_types):
    if not isinstance(raw, list):
        _reject("group_by must be a list")
    if len(raw) > _MAX_GROUP_BY:
        _reject("group_by has too many fields")
    names = []
    seen = set()
    for field in raw:
        if type(field) is not str or field not in field_types:
            _reject("group_by references an unknown field")
        if field in seen:
            _reject("duplicate group_by field")
        seen.add(field)
        names.append(field)
    return names


def _validate_metrics(raw, field_types):
    if not isinstance(raw, list):
        _reject("metrics must be a list")
    if len(raw) > _MAX_METRICS:
        _reject("metrics has too many entries")
    metrics = []
    aliases = set()
    for item in raw:
        if not isinstance(item, dict):
            _reject("metric must be an object")
        keys = set(item)
        if not keys <= {"op", "field", "as"} or "op" not in keys or "as" not in keys:
            _reject("metric has invalid keys")
        op = item["op"]
        alias = item["as"]
        if type(op) is not str or op not in _METRIC_OPS:
            _reject("metric has an invalid operator")
        if type(alias) is not str or not alias or len(alias) > _MAX_NAME_LENGTH:
            _reject("invalid metric name")
        if alias in aliases:
            _reject("duplicate metric name")
        aliases.add(alias)

        field = None
        if "field" in item:
            field = item["field"]
            if type(field) is not str or field not in field_types:
                _reject("metric references an unknown field")
        if op != "count" and field is None:
            _reject("metric requires a field")

        output_type = "integer"
        if field is not None:
            field_type = field_types[field]
            if op in ("sum", "avg") and field_type not in ("integer", "number"):
                _reject("numeric metric requires a numeric field")
            if op in ("min", "max") and field_type not in (
                "integer",
                "number",
                "string",
            ):
                _reject("ordered metric requires an ordered field")
            if op == "avg":
                output_type = "number"
            elif op in ("sum", "min", "max"):
                output_type = field_type
        metrics.append(
            {"op": op, "field": field, "as": alias, "type": output_type}
        )
    return metrics


def _validate_order_by(raw, schema):
    if not isinstance(raw, list):
        _reject("order_by must be a list")
    if len(raw) > _MAX_ORDER_BY:
        _reject("order_by has too many entries")
    order = []
    seen = set()
    for item in raw:
        if not isinstance(item, dict):
            _reject("order_by entry must be an object")
        keys = set(item)
        if not keys <= {"field", "desc"} or "field" not in keys:
            _reject("order_by entry has invalid keys")
        field = item["field"]
        if type(field) is not str or field not in schema:
            _reject("order_by references an unknown field")
        if field in seen:
            _reject("duplicate order_by field")
        seen.add(field)
        if "desc" in item:
            desc = item["desc"]
            if type(desc) is not bool:
                _reject("order_by desc must be a boolean")
        else:
            desc = False
        order.append((field, desc))
    return order


def _validate_select(raw, schema):
    if not isinstance(raw, list):
        _reject("select must be a list")
    if len(raw) > _MAX_SELECT:
        _reject("select has too many fields")
    selected = []
    seen = set()
    for field in raw:
        if type(field) is not str or field not in schema:
            _reject("select references an unknown field")
        if field in seen:
            _reject("duplicate select field")
        seen.add(field)
        selected.append(field)
    return selected


def _validate_spec(spec, field_types):
    if not isinstance(spec, dict):
        _reject("spec must be an object")
    for key in spec:
        if type(key) is not str or key not in _SPEC_KEYS:
            _reject("spec contains an unknown key")

    where = (
        _validate_where(spec["where"], field_types)
        if "where" in spec
        else []
    )
    group_by = (
        _validate_group_by(spec["group_by"], field_types)
        if "group_by" in spec
        else []
    )
    metrics = (
        _validate_metrics(spec["metrics"], field_types)
        if "metrics" in spec
        else []
    )
    if group_by and not metrics:
        _reject("group_by requires at least one metric")

    group_names = set(group_by)
    for metric in metrics:
        if metric["as"] in group_names:
            _reject("metric name collides with a group field")

    if group_by or metrics:
        schema = {}
        ordered_fields = []
        for name in group_by:
            schema[name] = field_types[name]
            ordered_fields.append({"name": name, "type": field_types[name]})
        for metric in metrics:
            schema[metric["as"]] = metric["type"]
            ordered_fields.append(
                {"name": metric["as"], "type": metric["type"]}
            )
    else:
        schema = dict(field_types)
        ordered_fields = [
            {"name": name, "type": field_type}
            for name, field_type in field_types.items()
        ]

    order_by = (
        _validate_order_by(spec["order_by"], schema)
        if "order_by" in spec
        else []
    )
    select = (
        _validate_select(spec["select"], schema)
        if "select" in spec
        else None
    )
    if select is not None:
        fields = [{"name": name, "type": schema[name]} for name in select]
    else:
        fields = ordered_fields

    if "limit" in spec:
        limit = spec["limit"]
        if type(limit) is not int or limit < 1 or limit > 1000:
            _reject("limit must be an integer from 1 to 1000")
    else:
        limit = 500
    if "offset" in spec:
        offset = spec["offset"]
        if type(offset) is not int or offset < 0:
            _reject("offset must be a non-negative integer")
    else:
        offset = 0

    return {
        "where": where,
        "group_by": group_by,
        "metrics": metrics,
        "order_by": order_by,
        "select": select,
        "fields": fields,
        "schema": schema,
        "limit": limit,
        "offset": offset,
    }


def _matches(actual, op, expected):
    if op == "is_null":
        return (actual is None) == expected
    if actual is None:
        return False
    if op == "eq":
        return actual == expected
    if op == "ne":
        return actual != expected
    if op == "gt":
        return actual > expected
    if op == "gte":
        return actual >= expected
    if op == "lt":
        return actual < expected
    if op == "lte":
        return actual <= expected
    if op == "in":
        return actual in expected
    return False


def _sum_values(values):
    total = 0
    for value in values:
        try:
            total = total + value
        except OverflowError:
            _reject("numeric overflow")
        if type(total) is float and not math.isfinite(total):
            _reject("numeric overflow")
    return total


def _aggregate(rows, group_by, metrics):
    if not group_by and not metrics:
        return rows

    groups = {}
    if not group_by:
        # A global aggregate exists even when the filtered input is empty.
        groups[()] = list(rows)
    else:
        for row in rows:
            key = tuple(row.get(name) for name in group_by)
            bucket = groups.get(key)
            if bucket is None:
                if len(groups) >= _MAX_GROUPS:
                    _reject("too many groups")
                bucket = []
                groups[key] = bucket
            bucket.append(row)

    output = []
    for key, bucket in groups.items():
        result = {}
        for index, name in enumerate(group_by):
            result[name] = key[index]
        for metric in metrics:
            op = metric["op"]
            field = metric["field"]
            if op == "count":
                if field is None:
                    value = len(bucket)
                else:
                    value = sum(1 for row in bucket if row.get(field) is not None)
            elif op == "count_distinct":
                seen = set()
                for row in bucket:
                    cell = row.get(field)
                    if cell is not None:
                        seen.add(cell)
                value = len(seen)
            elif op == "sum":
                values = [
                    row.get(field)
                    for row in bucket
                    if row.get(field) is not None
                ]
                value = _sum_values(values) if values else None
            elif op == "avg":
                values = [
                    row.get(field)
                    for row in bucket
                    if row.get(field) is not None
                ]
                if not values:
                    value = None
                else:
                    total = _sum_values(values)
                    try:
                        value = total / len(values)
                    except OverflowError:
                        _reject("numeric overflow")
                    if type(value) is float and not math.isfinite(value):
                        _reject("numeric overflow")
            elif op in ("min", "max"):
                values = [
                    row.get(field)
                    for row in bucket
                    if row.get(field) is not None
                ]
                if not values:
                    value = None
                else:
                    try:
                        value = min(values) if op == "min" else max(values)
                    except TypeError:
                        _reject("values are not comparable")
            else:  # pragma: no cover - guarded by validation
                _reject("invalid metric operator")
            result[metric["as"]] = value
        output.append(result)
    return output


def _sort_rows(rows, order_by):
    if not order_by or len(rows) < 2:
        return list(rows)

    def compare(left, right):
        for field, desc in order_by:
            left_value = left.get(field)
            right_value = right.get(field)
            if left_value is None:
                if right_value is None:
                    continue
                return 1
            if right_value is None:
                return -1
            if left_value < right_value:
                result = -1
            elif left_value > right_value:
                result = 1
            else:
                result = 0
            if result:
                return -result if desc else result
        return 0

    return sorted(rows, key=cmp_to_key(compare))


def transform(frame, spec):
    """Filter, group, sort, project and paginate a typed frame.

    ``spec`` is an untrusted JSON-style object accepting only ``where``,
    ``group_by``, ``metrics``, ``order_by``, ``select``, ``limit`` and
    ``offset``.  Invalid input raises ``ValueError``.
    """
    field_types = _validate_frame(frame)
    options = _validate_spec(spec, field_types)
    rows = frame["rows"]

    work = len(rows) * (
        len(field_types)
        + len(options["where"])
        + len(options["group_by"])
        + len(options["metrics"])
        + len(options["order_by"])
        + 1
    )
    if work > _MAX_OPERATIONS:
        _reject("operation scale limit exceeded")

    if options["where"]:
        filtered = []
        conditions = options["where"]
        for row in rows:
            matched = True
            for field, op, expected in conditions:
                if not _matches(row.get(field), op, expected):
                    matched = False
                    break
            if matched:
                filtered.append(row)
    else:
        filtered = list(rows)

    aggregated = _aggregate(
        filtered, options["group_by"], options["metrics"]
    )
    ordered = _sort_rows(aggregated, options["order_by"])

    select = options["select"]
    if select is None:
        names = [field["name"] for field in options["fields"]]
    else:
        names = select
    projected = [
        {name: row.get(name) for name in names}
        for row in ordered
    ]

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

    return {
        "fields": [dict(field) for field in options["fields"]],
        "rows": page,
        "total": total,
        "next_offset": next_offset,
    }
