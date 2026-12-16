"""Validated named derived datasets and their dependency chains.

Named datasets may reference a built-in frame table or another named dataset,
regardless of declaration order. Intermediate layers are always materialized
as complete frames capped at 1000 rows; only the selected terminal layer is
paginated normally.
"""

import hashlib
import json
import re

import dataset_lineage

ALGORITHM_VERSION = 1
MAX_STEPS = 8
MAX_INTERMEDIATE_ROWS = 1000

_NAME = re.compile("custom_[a-z0-9_]{1,48}")


class TooLarge(Exception):
    """An intermediate named-dataset layer would need truncation."""


def _canonical(value):
    return json.dumps(
        value,
        ensure_ascii=True,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )


def _row_count(frame):
    rows = frame.get("rows") if isinstance(frame, dict) else None
    return len(rows) if isinstance(rows, list) else None


def resolve(items, frames, transform):
    """Validate definitions and resolve dependency chains in any order."""
    if not isinstance(items, list):
        raise ValueError("配置应包含 datasets 数组，最多 64 项")
    ordered = []
    by_name = {}
    for item in items:
        if not isinstance(item, dict) or set(item) != {"name", "title", "from", "transform"}:
            raise ValueError("配置包含非法字段")
        name, title, origin, recipe = (
            item["name"], item["title"], item["from"], item["transform"],
        )
        if (
            not isinstance(name, str)
            or not _NAME.fullmatch(name)
            or name in by_name
            or not isinstance(title, str)
            or not 1 <= len(title.strip()) <= 96
            or not isinstance(origin, str)
            or not isinstance(recipe, dict)
            or recipe.keys() & {"limit", "offset"}
        ):
            raise ValueError("数据集需要唯一的 custom_ 名称、标题、目标表和不含分页的转换")
        by_name[name] = item
        ordered.append(item)

    state = {}
    resolved = {}

    def build(name):
        mark = state.get(name)
        if mark == 1:
            raise ValueError("命名数据集存在循环依赖")
        if mark == 2:
            return resolved[name]
        state[name] = 1
        item = by_name[name]
        origin = item["from"]
        if origin in frames:
            chain = [origin]
            base_fields = frames[origin]["fields"]
        elif origin in by_name:
            parent = build(origin)
            chain = list(parent["chain"])
            base_fields = parent["fields"]
        else:
            raise ValueError("命名数据集引用了不存在的表或数据集")
        chain.append(name)
        if len(chain) - 1 > MAX_STEPS:
            raise ValueError("命名数据集依赖链最多 8 步")
        fields = transform({"fields": base_fields, "rows": []}, item["transform"])["fields"]
        definition = dict(item, fields=fields, chain=chain, shape="table")
        resolved[name] = definition
        state[name] = 2
        return definition

    for item in ordered:
        build(item["name"])
    return {item["name"]: resolved[item["name"]] for item in ordered}


def snapshot_version(source_version, definitions, chain, digest):
    """Bind a derived snapshot to the root source, every step and algorithm."""
    material = [definitions[name] for name in chain[1:]]
    return digest([source_version, ALGORITHM_VERSION, material])


def _cache_tag(definition):
    material = {
        "from": definition.get("from"),
        "transform": definition.get("transform"),
        "chain": definition.get("chain"),
        "algorithm_version": ALGORITHM_VERSION,
    }
    return hashlib.sha256(_canonical(material).encode("utf-8")).hexdigest()[:16]


def run_chain(query_frame, key, chain, definitions, base_frame, caller_spec, cache):
    """Apply intermediate layers completely, then execute the terminal layer."""
    current = base_frame
    trace = []
    layers = list(chain[1:])
    for index, layer in enumerate(layers):
        definition = definitions[layer]
        terminal = index == len(layers) - 1
        input_frame = current
        input_rows = _row_count(input_frame)
        if terminal:
            spec = {**definition["transform"], **caller_spec}
            cache_key = (key, layer, _cache_tag(definition))
            if cache_key in cache:
                cached = cache[cache_key]
                page_spec = {
                    name: caller_spec[name]
                    for name in ("limit", "offset")
                    if name in caller_spec
                }
                result = query_frame(cached, page_spec)
                total = _row_count(cached)
                trace.append({
                    "layer": layer,
                    "definition": definition,
                    "spec": spec,
                    "input_frame": input_frame,
                    "input_rows": input_rows,
                    "result": result,
                    "total": total,
                    "output_rows": len(result.get("rows", [])),
                    "terminal": True,
                })
                return result, trace
        else:
            cache_key = (key, layer, _cache_tag(definition))
            if cache_key in cache:
                cached = cache[cache_key]
                total = _row_count(cached)
                current = cached
                trace.append({
                    "layer": layer,
                    "definition": definition,
                    "spec": definition["transform"],
                    "input_frame": input_frame,
                    "input_rows": input_rows,
                    "result": {"fields": cached["fields"], "rows": [], "total": total},
                    "total": total,
                    "output_rows": total,
                    "terminal": False,
                })
                continue
            spec = {
                **definition["transform"],
                "limit": MAX_INTERMEDIATE_ROWS,
                "offset": 0,
            }
        result = query_frame(current, spec)
        total = result.get("total")
        if not isinstance(total, int) or isinstance(total, bool) or total < 0:
            raise ValueError("转换结果缺少有效的行数")
        if terminal:
            output_rows = len(result.get("rows", []))
            current = result
            if (
                total <= MAX_INTERMEDIATE_ROWS
                and result.get("next_offset") is None
                and len(result.get("rows", [])) == total
            ):
                cache[cache_key] = {
                    "fields": result["fields"],
                    "rows": result["rows"],
                }
        else:
            rows = result.get("rows", [])
            if (
                total > MAX_INTERMEDIATE_ROWS
                or result.get("next_offset") is not None
                or len(rows) != total
            ):
                raise TooLarge("中间派生结果超过 1000 行，请缩小范围或调整筛选后重试")
            output_rows = total
            current = {"fields": result["fields"], "rows": rows}
            cache[cache_key] = current
        trace.append({
            "layer": layer,
            "definition": definition,
            "spec": spec,
            "input_frame": input_frame,
            "input_rows": input_rows,
            "result": result,
            "total": total,
            "output_rows": output_rows,
            "terminal": terminal,
        })
    return current, trace


def _append_ops(steps, entry):
    definition = entry["definition"]
    terminal = entry["terminal"]
    page_spec = entry["spec"] if terminal else definition["transform"]
    frame_obj = entry["input_frame"]
    result = entry["result"]
    input_rows = entry["input_rows"]
    total = entry["total"]
    has_aggregate = bool(page_spec.get("group_by") or page_spec.get("metrics"))

    where = page_spec.get("where")
    where_out = None
    if isinstance(where, list) and where:
        if not has_aggregate:
            where_out = total
        else:
            where_out = dataset_lineage._partial_total(frame_obj, {"where": where})
        steps.append(dataset_lineage._add_counts(
            dataset_lineage._where_step(where), input_rows, where_out,
        ))
    group_by = page_spec.get("group_by")
    metrics = page_spec.get("metrics")
    filtered_in = where_out if (isinstance(where, list) and where) else input_rows
    if isinstance(group_by, list) and group_by:
        group_out = total if has_aggregate else None
        steps.append(dataset_lineage._add_counts(
            dataset_lineage._group_step(group_by), filtered_in, group_out,
        ))
    if isinstance(metrics, list) and metrics:
        metrics_out = total if has_aggregate else None
        steps.append(dataset_lineage._add_counts(
            dataset_lineage._metrics_step(metrics), filtered_in, metrics_out,
        ))
    order_by = page_spec.get("order_by")
    if isinstance(order_by, list) and order_by:
        steps.append(dataset_lineage._add_counts(
            dataset_lineage._order_step(order_by), total, total,
        ))
    select_step = dataset_lineage._select_step(
        page_spec.get("select"), result, frame_obj,
    )
    steps.append(dataset_lineage._add_counts(select_step, total, total))
    if terminal:
        limit = page_spec.get("limit", 500)
        offset = page_spec.get("offset", 0)
        steps.append(dataset_lineage._pagination_step(
            limit,
            offset,
            "limit" not in page_spec,
            "offset" not in page_spec,
            total,
            entry["output_rows"],
        ))


def lineage(dataset, source, base_target, base_frame, chain, definitions, trace,
            requested, effective, frame_defaults, side_frames):
    """Describe every derivation step without copying values or source payloads."""
    steps = [dataset_lineage._source_step(source)]
    steps.append(dataset_lineage._scope_step(
        source, effective, requested, name=base_target,
    ))
    defaults = dataset_lineage._defaults_step(frame_defaults)
    if defaults:
        steps.append(defaults)
    base_rows = _row_count(base_frame)
    frame_step = dataset_lineage._frame_step(base_target, source, base_frame)
    if base_target == "project_list" and "project" in effective:
        frame_step["label"] += "；并按 project 字段限定基础表范围（字段值省略）"
    steps.append(dataset_lineage._add_counts(frame_step, None, base_rows))

    layers = list(chain[1:])
    for index, entry in enumerate(trace, 1):
        definition = entry["definition"]
        layer = entry["layer"]
        origin = definition.get("from", base_target)
        if len(layers) == 1:
            label = (
                f"本地命名数据集「{definition.get('title', '')}」：基于表 {origin} "
                "的固定转换，定义与本次范围、分页参数合并后执行"
            )
        else:
            label = (
                f"本地命名派生集第 {index}/{len(layers)} 步 {layer}"
                f"「{definition.get('title', '')}」：依赖 {origin}，"
                f"链路 {' → '.join(chain)}；输入 {entry['input_rows']} 行，"
                f"输出 {entry['total']} 行"
            )
        custom_step = {
            "op": "custom",
            "label": label,
            "derived_from": origin,
            "dataset": layer if len(layers) > 1 else dataset,
            "chain": list(chain),
            "step": index,
            "steps": len(layers),
        }
        steps.append(dataset_lineage._add_counts(
            custom_step, entry["input_rows"], entry["total"],
        ))
        _append_ops(steps, entry)

    terminal = trace[-1]
    terminal_result = terminal["result"]
    terminal_rows = None
    if isinstance(terminal_result, dict) and isinstance(terminal_result.get("rows"), list):
        terminal_rows = len(terminal_result["rows"])
    context = {
        "dataset": dataset,
        "requested": requested,
        "effective": effective,
        "chain": list(chain),
        "definitions": [
            {
                "name": name,
                "from": definitions[name].get("from"),
                "transform": definitions[name].get("transform"),
            }
            for name in chain[1:]
        ],
        "transform": terminal["spec"],
        "derived_from": definitions[chain[-1]].get("from"),
        "algorithm_version": ALGORITHM_VERSION,
    }
    return dataset_lineage._finish(
        source,
        None,
        dataset,
        steps,
        side_frames or {},
        context,
        input_rows=base_rows,
        output_rows=terminal_rows,
        total_rows=terminal["total"],
    )
