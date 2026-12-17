"""Read-only provenance metadata for successful dataset responses.

The lineage records the source snapshot, the real transformation chain and the
row counts we already know. It never copies row values, source payloads,
request parameter values, filesystem paths or private configuration text.
"""

import hashlib
import json

import board_frames
from frame_transform import transform as _transform

VERSION = 1

_SOURCE_LABELS = {
    "analytics": "客户端历史与用量本地快照",
    "directory": "Codex 项目与会话索引",
    "projects": "Codex 项目、会话与复盘证据",
    "team": "开发团队工单与修订快照",
    "protection": "本机数据保护状态",
    "inventory": "数据源与资产清单",
    "rust": "Rust 事件索引（Master）",
}

_PROJECT_FIELDS = ("review", "delegated", "names", "archived", "handoff", "workstations")
_PROJECT_DEFAULTS = {key: "0" for key in _PROJECT_FIELDS}
_RUST_SCOPE_FIELDS = ("project", "source", "session", "tool", "since_ms", "until_ms")
_TEAM_SCOPE_FIELDS = ("task", "rev", "source")

_WHERE_OPS = {
    "eq": "等于",
    "ne": "不等于",
    "gt": "大于",
    "gte": "大于等于",
    "lt": "小于",
    "lte": "小于等于",
    "in": "属于",
    "is_null": "空值判断",
}


def _canonical(value):
    return json.dumps(
        value,
        ensure_ascii=True,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )


def _digest(value):
    return hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()[:32]


def _safe_digest(value):
    try:
        return _digest(value)
    except (TypeError, ValueError):
        return hashlib.sha256(repr(value).encode("utf-8")).hexdigest()[:32]


def _add_counts(step, input_rows=None, output_rows=None):
    if isinstance(input_rows, int) and not isinstance(input_rows, bool):
        step["input_rows"] = input_rows
        step["rows_in"] = input_rows
    if isinstance(output_rows, int) and not isinstance(output_rows, bool):
        step["output_rows"] = output_rows
        step["rows_out"] = output_rows
    return step


def _finish(source, snapshot, dataset, steps, frames, context,
            input_rows=None, output_rows=None, total_rows=None):
    lineage = {
        "version": VERSION,
        "source": source,
        "source_snapshot": snapshot,
        "dataset": dataset,
        "steps": steps,
        "frames": frames,
        "query_digest": _safe_digest(context),
    }
    if isinstance(input_rows, int) and not isinstance(input_rows, bool):
        lineage["input_rows"] = input_rows
        lineage["rows_in"] = input_rows
    if isinstance(output_rows, int) and not isinstance(output_rows, bool):
        lineage["output_rows"] = output_rows
        lineage["rows_out"] = output_rows
    if isinstance(total_rows, int) and not isinstance(total_rows, bool):
        lineage["total_rows"] = total_rows
    lineage["fingerprint"] = _digest(lineage)
    return lineage


def _source_step(source, prefix="来源：读取"):
    name = _SOURCE_LABELS.get(source, source)
    return {"op": "source", "label": f"{prefix}{name}（{source}）"}


def _scope_projects(effective, requested):
    defaults = dict(_PROJECT_DEFAULTS)
    parts = []
    for key, default in defaults.items():
        value = effective.get(key, default)
        if key in requested:
            status = "指定"
        elif value != default:
            status = "表默认"
        else:
            status = "默认"
        parts.append(f"{key}={value}（{status}）")
    scope = []
    for key in ("project", "session"):
        if key in effective:
            scope.append(f"{key}（已指定，值省略）")
        else:
            scope.append(f"{key}（未指定）")
    default_text = "、".join(f"{key}={value}" for key, value in defaults.items())
    label = (
        f"范围（scope）：默认范围字段 {default_text}；当前生效 "
        + "、".join(parts)
        + "；项目/会话范围 "
        + "、".join(scope)
    )
    if "session" in effective:
        label += "；指定 session 时自动读取该会话复盘证据"
    meta = {
        "default_scope_fields": defaults,
        "effective_scope": {key: effective.get(key, value) for key, value in defaults.items()},
        "specified_scope_fields": sorted(
            key for key in ("project", "session") if key in effective
        ),
    }
    return label, meta


def _scope_rust(effective, name):
    fields = list(_RUST_SCOPE_FIELDS)
    if name == "event_facts":
        fields.append("after")
    specified = [key for key in _RUST_SCOPE_FIELDS if key in effective]
    missing = [key for key in _RUST_SCOPE_FIELDS if key not in effective]
    if specified:
        label = (
            "范围（scope）：默认不过滤 project、source/session、tool、since_ms/until_ms；"
            "已指定字段："
            + "、".join(specified)
            + "；未指定字段："
            + "、".join(missing)
            + "；时间区间左闭右开（since_ms 含、until_ms 不含），参数值省略"
        )
    else:
        label = (
            "范围（scope）：默认范围字段 project、source/session、tool、since_ms/until_ms "
            "均未指定，读取全部已索引事件；时间区间左闭右开（since_ms 含、until_ms 不含）"
        )
    return label, {
        "default_scope_fields": fields,
        "specified_scope_fields": specified,
    }


def _scope_step(source, effective, requested, name=None):
    if source == "projects":
        label, meta = _scope_projects(effective, requested)
        return {"op": "scope", "label": label, **meta}
    if source == "analytics":
        label = (
            "范围（scope）：默认范围字段 来源=全部可读客户端历史、日期=全部可用日期；"
            "按会话开始日 UTC+8 归组，缺失日期不分配到日/月/星期桶；无查询参数"
        )
        return {"op": "scope", "label": label}
    if source == "directory" and name == "project_summary" and effective.get("archived") == "1":
        return {"op":"scope","label":"范围（scope）：含已归档会话的 Codex 项目统计。仅读取目录索引。"}
    if source == "directory" and name == "project_usage":
        return {"op":"scope","label":"范围（scope）：未归档 Codex 目录与同工作目录 DSH 统计，按 UTC+8 会话创建日汇总已知累计 Token；非当日消耗。"}
    if source == "directory":
        label = (
            "范围（scope）：默认范围字段 archived=0（仅未归档项目与会话）；"
            "只读目录索引，不读取复盘证据；无查询参数"
        )
        return {"op": "scope", "label": label}
    if source == "team":
        specified = [key for key in _TEAM_SCOPE_FIELDS if key in effective]
        if specified:
            label = (
                "范围（scope）：默认范围字段 task、rev、source 未指定时读取全部工单与当前修订；"
                "已指定字段："
                + "、".join(specified)
                + "（字段值省略）"
            )
        else:
            label = (
                "范围（scope）：默认范围字段 task、rev、source 均未指定，"
                "读取全部工单与当前修订"
            )
        return {
            "op": "scope",
            "label": label,
            "default_scope_fields": list(_TEAM_SCOPE_FIELDS),
            "specified_scope_fields": specified,
        }
    if source == "protection":
        agent = effective.get("agent", "cursor")
        label = (
            f"范围（scope）：默认范围字段 agent（默认 cursor）；当前生效 agent={agent}；"
            "包含备份版本与来源保护范围"
        )
        return {
            "op": "scope",
            "label": label,
            "default_scope_fields": {"agent": "cursor"},
            "effective_scope": {"agent": agent},
        }
    if source == "inventory":
        label = "范围（scope）：无查询参数，默认读取全部数据源与资产清单概览"
        return {
            "op": "scope",
            "label": label,
            "default_scope_fields": {},
        }
    if source == "rust":
        label, meta = _scope_rust(effective, name)
        return {"op": "scope", "label": label, **meta}
    label = "范围（scope）：未设置额外默认范围字段"
    return {"op": "scope", "label": label}


def _defaults_step(frame_defaults):
    if not frame_defaults:
        return None
    text = "、".join(
        f"{key}={value}" for key, value in sorted(frame_defaults.items())
    )
    return {
        "op": "defaults",
        "label": f"表默认范围字段：{text}",
        "default_scope_fields": dict(sorted(frame_defaults.items())),
    }


def _where_step(where):
    parts = []
    conditions = []
    for item in where:
        field = item.get("field")
        op = item.get("op")
        value = item.get("value")
        if op == "is_null":
            is_null = bool(value)
            parts.append(f"{field} {'为空' if is_null else '非空'}")
            conditions.append({"field": field, "op": op, "is_null": is_null})
        elif op == "in":
            count = len(value) if isinstance(value, list) else 0
            parts.append(f"{field} 属于 {count} 个取值（值省略）")
            conditions.append({"field": field, "op": op, "value_count": count})
        else:
            text = _WHERE_OPS.get(op, op)
            parts.append(f"{field} {text}（{op}，比较值省略）")
            conditions.append({"field": field, "op": op})
    return {
        "op": "where",
        "label": "筛选（where）：" + "；".join(parts),
        "conditions": conditions,
    }


def _group_step(group_by):
    return {
        "op": "group_by",
        "label": "分组（group_by）：字段 " + "、".join(group_by),
        "fields": list(group_by),
    }


def _metrics_step(metrics):
    parts = []
    meta = []
    for item in metrics:
        op = item.get("op")
        field = item.get("field")
        alias = item.get("as")
        expr = f"{op}({field})" if field is not None else f"{op}(*)"
        parts.append(f"{expr} 输出为 {alias}")
        meta.append({"op": op, "field": field, "as": alias})
    return {
        "op": "metrics",
        "label": "聚合（metrics）：" + "；".join(parts),
        "metrics": meta,
    }


def _order_step(order_by):
    parts = []
    meta = []
    for item in order_by:
        field = item.get("field")
        desc = bool(item.get("desc", False))
        parts.append(f"{field} {'降序' if desc else '升序'}")
        meta.append({"field": field, "desc": desc})
    return {
        "op": "order_by",
        "label": "排序（order_by）：" + "、".join(parts) + "；空值置后",
        "order": meta,
    }


def _select_step(selected, result, frame_obj):
    if selected is not None:
        names = list(selected)
        fields = [field for field in names]
        label = (
            "选列（select）：" + ("、".join(names) if names else "无（空列集合）")
        )
    else:
        raw_fields = result.get("fields") if isinstance(result, dict) else None
        if not isinstance(raw_fields, list):
            raw_fields = frame_obj.get("fields", [])
        fields = [field.get("name") for field in raw_fields if isinstance(field, dict)]
        label = (
            "选列（select）：未指定，保留全部输出字段 "
            + ("、".join(str(name) for name in fields) if fields else "无")
        )
    return {
        "op": "select",
        "label": label,
        "fields": fields,
    }


def _pagination_step(limit, offset, limit_default, offset_default, input_rows, output_rows):
    label = (
        f"分页：offset={offset}{'（默认）' if offset_default else ''}、"
        f"limit={limit}{'（默认）' if limit_default else ''}"
    )
    if output_rows is not None:
        label += f"；返回 {output_rows} 行"
    if input_rows is not None:
        label += f"（分页前共 {input_rows} 行）"
    step = {
        "op": "pagination",
        "label": label,
        "offset": offset,
        "limit": limit,
        "offset_default": bool(offset_default),
        "limit_default": bool(limit_default),
    }
    return _add_counts(step, input_rows, output_rows)


def _partial_total(frame_obj, spec):
    rows = frame_obj.get("rows")
    if not isinstance(rows, list) or len(rows) > 10000:
        return None
    try:
        result = _transform(frame_obj, spec)
    except Exception:
        return None
    total = result.get("total")
    if isinstance(total, int) and not isinstance(total, bool):
        return total
    return None


def _row_count(frame_obj):
    rows = frame_obj.get("rows") if isinstance(frame_obj, dict) else None
    if isinstance(rows, list):
        return len(rows)
    return None


def _frame_fields(frame_obj):
    fields = frame_obj.get("fields") if isinstance(frame_obj, dict) else None
    if not isinstance(fields, list):
        return []
    return [
        field["name"]
        for field in fields
        if isinstance(field, dict) and isinstance(field.get("name"), str)
    ]


def _frame_step(target, source, frame_obj):
    row_count = None
    if isinstance(frame_obj, dict):
        rows = frame_obj.get("rows")
        row_count = len(rows) if isinstance(rows, list) else None
    fields = _frame_fields(frame_obj)
    # The table title is stable product metadata, not a source payload.
    title = board_frames.FRAMES.get(target, {}).get("title", "")
    title_text = f"「{title}」" if title else ""
    field_text = "、".join(fields) if fields else "无"
    label = (
        f"生成结构化表 {target}{title_text}：按字段白名单投影为 {len(fields)} 列"
        f"（{field_text}）"
    )
    step = {
        "op": "frame",
        "label": label,
        "table": target,
        "fields": fields,
    }
    return _add_counts(step, None, row_count)


_AGGREGATION_RULES = {
    "daily_totals": (
        "汇总口径（daily_totals）：从 analytics 来源快照按会话开始日（UTC+8）即时累加，"
        "按 day 递增输出；仅纳入可读状态（ready、partial）且日期非空的记录，"
        "缺失日期不分摊到具体日期（保留在覆盖 unknown_date），"
        "缺失 Token 保留 null，明确报告的 0 保持 0；"
        "sessions、known、tokens 按日跨来源累加，"
        "agents 为该日有记录的来源种类数（按来源去重，同一来源同日只计一次）"
    ),
}


def _aggregation_step(name):
    label = _AGGREGATION_RULES.get(name)
    if not label:
        return None
    return {"op": "aggregation", "label": label}


def _side_frame_lineage(name, source, frame_obj, requested, effective, frame_defaults,
                        project_scoped=False):
    steps = [_source_step(source)]
    steps.append(_scope_step(source, effective, requested, name=name))
    aggregation = _aggregation_step(name)
    if aggregation:
        steps.append(aggregation)
    defaults = _defaults_step(frame_defaults)
    if defaults:
        steps.append(defaults)
    frame_step = _frame_step(name, source, frame_obj)
    if project_scoped:
        frame_step["label"] += "；并按 project 字段限定基础表范围（字段值省略）"
    steps.append(frame_step)
    return steps


def side_frame_lineage(name, source, frame_obj, requested, effective, frame_defaults,
                       project_scoped=False):
    return _side_frame_lineage(
        name, source, frame_obj, requested, effective, frame_defaults, project_scoped
    )


def frame_lineage(dataset, source, target, frame_obj, spec, result, requested,
                  effective, frame_defaults, custom, side_frames=None):
    rows_in = _row_count(frame_obj)
    total = result.get("total") if isinstance(result, dict) else None
    if not isinstance(total, int) or isinstance(total, bool):
        total = None
    page_rows = result.get("rows") if isinstance(result, dict) else None
    rows_out = len(page_rows) if isinstance(page_rows, list) else None
    page_spec = spec if isinstance(spec, dict) else {}
    has_aggregate = bool(page_spec.get("group_by") or page_spec.get("metrics"))

    steps = [_source_step(source)]
    steps.append(_scope_step(source, effective, requested, name=target))
    aggregation = _aggregation_step(target)
    if aggregation:
        steps.append(aggregation)
    defaults = _defaults_step(frame_defaults)
    if defaults:
        steps.append(defaults)
    if custom:
        custom_name = custom.get("title", "")
        origin = custom.get("from", target)
        steps.append({
            "op": "custom",
            "label": (
                f"本地命名数据集「{custom_name}」：基于表 {origin} 的固定转换，"
                "定义与本次范围、分页参数合并后执行"
            ),
            "derived_from": origin,
            "dataset": dataset,
        })
    frame_step = _frame_step(target, source, frame_obj)
    if target == "project_list" and "project" in effective:
        frame_step["label"] += "；并按 project 字段限定基础表范围（字段值省略）"
    steps.append(_add_counts(frame_step, None, rows_in))

    where = page_spec.get("where")
    where_out = None
    if isinstance(where, list) and where:
        if not has_aggregate:
            where_out = total
        else:
            where_out = _partial_total(frame_obj, {"where": where})
        where_step = _add_counts(_where_step(where), rows_in, where_out)
        steps.append(where_step)

    group_by = page_spec.get("group_by")
    metrics = page_spec.get("metrics")
    filtered_in = where_out if (isinstance(where, list) and where) else rows_in
    if isinstance(group_by, list) and group_by:
        group_out = total if has_aggregate else None
        steps.append(_add_counts(_group_step(group_by), filtered_in, group_out))
    if isinstance(metrics, list) and metrics:
        metrics_out = total if has_aggregate else None
        steps.append(_add_counts(_metrics_step(metrics), filtered_in, metrics_out))

    order_by = page_spec.get("order_by")
    if isinstance(order_by, list) and order_by:
        steps.append(_add_counts(_order_step(order_by), total, total))

    select_step = _add_counts(
        _select_step(page_spec.get("select"), result, frame_obj), total, total
    )
    steps.append(select_step)

    limit = page_spec.get("limit", 500)
    offset = page_spec.get("offset", 0)
    steps.append(
        _pagination_step(
            limit,
            offset,
            "limit" not in page_spec,
            "offset" not in page_spec,
            total,
            rows_out,
        )
    )

    context = {
        "dataset": dataset,
        "requested": requested,
        "effective": effective,
        "transform": page_spec,
        "derived_from": custom.get("from") if custom else None,
    }
    return _finish(
        source,
        None,
        dataset,
        steps,
        side_frames or {},
        context,
        input_rows=rows_in,
        output_rows=rows_out,
        total_rows=total,
    )


def document_lineage(source, snapshot, dataset, result, requested, effective,
                     frame_defaults=None, frames=None, loading=False):
    steps = [_source_step(source)]
    steps.append(_scope_step(source, effective, requested, name=dataset))
    aggregation = _aggregation_step(dataset)
    if aggregation:
        steps.append(aggregation)
    defaults = _defaults_step(frame_defaults or {})
    if defaults:
        steps.append(defaults)
    if loading:
        steps.append({
            "op": "wait",
            "label": "来源索引尚未就绪，本次返回加载状态（202），暂无可统计行数",
        })
    frames = frames or {}
    if frames:
        steps.append({
            "op": "include",
            "label": f"附带读取同来源附表：{'、'.join(frames.keys())}",
            "tables": list(frames.keys()),
        })
    output_rows = None
    if isinstance(result, dict) and isinstance(result.get("rows"), list):
        output_rows = len(result["rows"])
    context = {
        "dataset": dataset,
        "requested": requested,
        "effective": effective,
    }
    return _finish(
        source,
        snapshot,
        dataset,
        steps,
        frames,
        context,
        output_rows=output_rows,
    )


def native_lineage(name, title, snapshot, effective, requested, result):
    rows = result.get("rows") if isinstance(result, dict) else None
    output_rows = len(rows) if isinstance(rows, list) else None
    steps = [{
        "op": "source",
        "label": f"来源：读取 Rust 事件索引（Master）表 {name}「{title}」",
    }]
    if output_rows is not None:
        _add_counts(steps[0], None, output_rows)
    steps.append(_scope_step("rust", effective, requested, name=name))

    limit_default = "limit" not in effective
    limit = int(effective.get("limit", 100))
    has_cursor = name == "event_facts" and "after" in effective
    truncated = bool(result.get("truncated", False)) if isinstance(result, dict) else False
    has_next = truncated or (
        isinstance(result, dict) and result.get("next_after") is not None
    )
    cursor_text = "按 after 游标续读（游标值省略）" if has_cursor else "首页，不使用 after 游标"
    if name == "event_facts":
        page_text = f"分页：limit={limit}{'（默认）' if limit_default else ''}；{cursor_text}"
    else:
        page_text = f"分页：limit={limit}{'（默认）' if limit_default else ''}；汇总表不支持 after 游标"
    page_text += "；结果已截断" if truncated else "；结果未截断"
    if has_next:
        page_text += "，仍有后续数据"
    page_step = {
        "op": "pagination",
        "label": page_text,
        "limit": limit,
        "limit_default": bool(limit_default),
        "cursor": bool(has_cursor),
        "truncated": truncated,
        "has_next": bool(has_next),
    }
    _add_counts(page_step, None, output_rows)
    steps.append(page_step)
    context = {
        "dataset": name,
        "requested": requested,
        "effective": effective,
    }
    return _finish(
        "rust",
        snapshot,
        name,
        steps,
        {},
        context,
        output_rows=output_rows,
    )


def attach_snapshot(lineage, snapshot):
    """Set the response snapshot and recompute the fingerprint in one place."""
    lineage["source_snapshot"] = snapshot
    lineage.pop("fingerprint", None)
    lineage["fingerprint"] = _digest(lineage)
    return lineage
