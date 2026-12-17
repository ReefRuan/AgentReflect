"""Local read API shared by official boards and independent clients.

An HTTP request owns its memoized source snapshots. No global cache retains
review evidence, and independent sources never claim a common transaction.
"""
import hashlib
import json
import re
import sqlite3
import time
from urllib.parse import parse_qs

from backend import daily_view
import board_frames
import dataset_lineage
import managed_sources
import named_datasets
import project_view
import session_messages
import session_usage
from workstations import dsh_index
import token_speed
from catalog import SourceUnavailable
from codex_index import PYTHON_INDEX, IndexUnavailable, RequestIndex
from frame_transform import transform
from large_frame import transform_large
from handoff import project_handoff
from history_vault import AGENTS
from master_source import Master, MasterError, NATIVE, OPTIONS, fields
from team_view import load_snapshot, query as team_query

SCHEMA = 1
BASE = "/api/v1/datasets"
VIEWS = {
    "analytics": ("客户端历史、用量与磁盘", ()),
    "directory": ("项目与会话目录", ()),
    "projects": ("项目、会话与证据", ("project","session","review","delegated","names","archived","handoff","workstations","messages","usage_timeline","usage","measure")),
    "team": ("团队工单与来源", ("task","rev","source")),
    "protection": ("数据保护状态", ("agent",)),
    "inventory": ("数据源与资产清单", ("agent","offset","search")),
}
SWITCHES = {"review","delegated","names","archived","handoff","workstations","messages","usage_timeline","usage"}
LEGACY = {"/api/"+k:k for k in ("analytics","projects","team","protection")}


class MissingDirectory(OSError):
    """The configured Codex index does not exist yet."""


class Rejected(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def load_definitions(path):
    """Load local named views only at startup. No runtime file selection or code."""
    if path is None:
        return {}
    with path.open("rb") as stream:
        raw=stream.read(65537)
    if len(raw)>65536:
        raise ValueError("数据集配置超过 64 KiB")
    spec=decode(raw)
    if (not isinstance(spec,dict) or set(spec)!={"datasets"} or
            not isinstance(spec["datasets"],list) or len(spec["datasets"])>64):
        raise ValueError("配置应包含 datasets 数组，最多 64 项")
    return named_datasets.resolve(spec["datasets"],board_frames.FRAMES,transform)


def catalog(master,definitions=None,extensions=None,daily_views=None):
    items = []
    for name,(title,params) in VIEWS.items():
        items.append(dict(name=name,title=title,kind="document",source=name,params=params,enabled=True,
                          frames=[n for n,d in board_frames.FRAMES.items() if d["source"]==name]))
    for name,spec in board_frames.FRAMES.items():
        params=VIEWS[spec["source"]][1]
        if name == "project_summary":
            params = ("archived",)
        items.append(dict(spec,name=name,kind="frame",enabled=True,params=params,shape="table",
                          chain=[name],algorithm_version=named_datasets.ALGORITHM_VERSION))
    for name,definition in (definitions or {}).items():
        chain=definition.get("chain") or [definition["from"],name]
        base=board_frames.FRAMES[chain[0]]
        items.append(dict(base,name=name,kind="custom",title=definition["title"],enabled=True,
                          fields=definition["fields"],params=VIEWS[base["source"]][1],
                          derived_from=definition["from"],shape="table",chain=list(chain),
                          algorithm_version=named_datasets.ALGORITHM_VERSION))
    for name,(title,rollup) in NATIVE.items():
        items.append(dict(name=name,title=title,source="rust",kind="rollup" if rollup else "events",
                          params=OPTIONS if rollup else OPTIONS+("after",),fields=fields(name),enabled=master.enabled))
    items.extend(table.describe() for table in (extensions or {}).values())
    items.extend(table.describe() for table in (daily_views or {}).values())
    return dict(schema_version=SCHEMA,datasets=items,
                query="/api/v1/query",max_queries=16,
                transforms=["where","group_by","metrics","order_by","select","offset","limit"])


def params_for(raw):
    if not isinstance(raw,dict) or len(raw)>20:
        raise ValueError
    params={}
    for k,v in raw.items():
        if not isinstance(k,str) or type(v) not in (str,int,bool):
            raise ValueError
        value=str(int(v) if isinstance(v,bool) else v)
        if not value.strip() or len(value)>2048 or "\x00" in value or "\ufffd" in value:
            raise ValueError
        value.encode("utf-8")
        if k in SWITCHES and value not in ("0","1"):
            raise ValueError
        params[k]=value
    return params


def from_query(query):
    if not query:
        return {}
    values=parse_qs(query,strict_parsing=True,keep_blank_values=True,max_num_fields=20,errors="strict")
    if any(len(items)!=1 for items in values.values()):
        raise ValueError
    return {key:items[0] for key,items in values.items()}


def digest(data, source=None):
    if source=="team" and isinstance(data,dict):
        data={k:v for k,v in data.items() if k!="observedAt"}
    return hashlib.sha256(json.dumps(data,ensure_ascii=True,sort_keys=True,
                                      separators=(",",":"),allow_nan=False).encode()).hexdigest()[:32]


def read_source(request, name, p):
    server = request.server
    # Only the project_summary frame may request the wider index scope.
    allowed = {"archived"} if name == "directory" else set(VIEWS[name][1])
    if p.keys()-allowed:
        raise ValueError
    if name=="directory":
        # Preserve the 503 contract. A missing source differs from a corrupt
        # database, and neither should be interpreted as an empty project list.
        try:
            (server.codex_home / "state_5.sqlite").lstat()
        except FileNotFoundError:
            raise MissingDirectory from None
        return project_view.directory(server.codex_home, reader=request.index, archived=p.get("archived")=="1")
    if name=="analytics":
        with server.history.lock:
            if getattr(server.history, "index_failed", False):
                raise IndexUnavailable("Codex history unavailable")
            request.history_engine = getattr(server.history, "index_engine", None)
            return server.history.snapshot
    if name=="protection":
        agent=p.get("agent","cursor")
        if agent not in AGENTS:
            raise ValueError
        return server.protection.report(agent)
    if name=="team":
        return team_query(server.catalog,**p)
    if name=="projects":
        kw={k:p[k]=="1" if k in SWITCHES else p[k] for k in p if k!="handoff"}
        usage=kw.pop("usage",False)
        measure=kw.pop("measure",None)
        if measure and (not usage or not p.get("project") or "session" in kw or
                        not re.fullmatch("[a-f0-9]{32}",measure)):
            raise ValueError
        messages=kw.pop("messages",False)
        timeline=kw.pop("usage_timeline",False)
        if (messages or timeline) and (not p.get("project") or not p.get("session") or kw.get("delegated")):
            raise ValueError
        if kw.pop("workstations",False):
            if "session" in kw:
                raise ValueError
            kw["external"]=lambda root: dsh_index(getattr(server,"catalog",None),root)
        if hasattr(server, "codex_index"):
            kw["reader"] = request.index
        data=project_view.query(server.codex_home, **kw)
        history = getattr(server, "history", None)
        if history and data.get("project") and hasattr(history, "output_rates"):
            with history.lock:
                rates = history.output_rates
            session = p.get("session")
            ids = {row["id"] for row in data["sessions"] if not session or row["id"] == session}
            data["outputRates"] = {"codex": token_speed.aggregate(rates["codex"].get(k) for k in ids)}
            if not session and rates["dsh"]:
                external = data.get("dshIndex")
                if external is None:
                    projects = request.index.directory(server.codex_home, kw.get("archived", False))[0]
                    root = next((r["path"] for r in projects if project_view.key(r["id"]) == data["project"]), None)
                    external = dsh_index(getattr(server, "catalog", None), root)
                data["outputRates"]["dsh"] = token_speed.aggregate(
                    rates["dsh"].get(row["session"]) for row in external["rows"])
        if usage:
            session_usage.attach(server.codex_home,request.index,data["sessions"],
                                 kw.get("archived",False),measure)
        if timeline:
            try:
                data["usageTimeline"] = session_messages.usage_timeline(
                    server.codex_home, request.index, p["project"], p["session"],
                    kw.get("archived", False))
            except OSError:
                data["usageTimeline"] = {"state": "unavailable"}
        if messages:
            try:
                data["transcript"]=session_messages.query(
                    server.codex_home,request.index,p["project"],p["session"],kw.get("archived",False))
            except OSError:
                data["transcriptError"]="对话正文暂不可读"
        if data["local"] and p.get("handoff")=="1":
            try:
                data["handoff"]=project_handoff(data, load_snapshot(), p.get("session"))
            except (SourceUnavailable,OSError,ValueError,KeyError):
                data["handoffError"]="当前工单快照不可用，仍可检查 Codex 来源。"
        return data
    if name=="inventory":
        agent=p.get("agent")
        if agent is not None and (not isinstance(agent,str) or agent not in AGENTS):
            raise ValueError
        raw_offset=p.get("offset","0")
        if not isinstance(raw_offset,str) or not re.fullmatch("[0-9]{1,9}",raw_offset):
            raise ValueError
        offset=int(raw_offset)
        search=p.get("search","")
        if not isinstance(search,str) or len(search)>80:
            raise ValueError
        return managed_sources.overview(server,agent=agent,offset=offset,search=search)
    raise ValueError


def query_frame(frame, spec):
    """Project trusted rows directly for deep pages. Never aggregate one page."""
    rows=frame["rows"]
    if spec.keys()-{"select","offset","limit"}:
        return (transform if len(rows)<=10000 else transform_large)(frame,spec)
    # Validate the specification before doing arithmetic with user values.
    transform({"fields":frame["fields"],"rows":[]}, spec)
    offset,limit=spec.get("offset",0),spec.get("limit",500)
    window={"fields":frame["fields"],"rows":rows[offset:offset+limit]}
    page=transform(window,{**spec,"offset":0})
    page["total"]=len(rows)
    page["next_offset"]=offset+limit if offset+limit<len(rows) else None
    return page


class Request:
    def __init__(self,server):
        self.server=server
        self.index = RequestIndex(getattr(server, "codex_index", PYTHON_INDEX))
        self.history_engine = None
        self.master=getattr(server,"master",None) or Master()
        self.definitions=getattr(server,"definitions",{})
        self.extensions=getattr(server,"extensions",{})
        # Local device reports are not part of the reflection extension registry.
        self.daily_views = getattr(server, "daily_views", {})
        self.snapshots={}
        self.frames={}
        self.derived={}
        self.native_version=None
        self.native_results={}

    def read_local_table(self, name, params, spec, source):
        if params.keys() - {"snapshot"}:
            raise ValueError
        if name not in self.snapshots:
            registry = self.daily_views if source == "device_daily" else self.extensions
            table = registry[name].read()
            self.snapshots[name] = (table, digest(table))
        table, version = self.snapshots[name]
        if params.get("snapshot", version) != version:
            if source == "device_daily":
                raise Rejected(409, "设备日表已更新，请从第一页重新查询")
            raise Rejected(409, "扩展表已更新，请从第一页重新查询")
        data = query_frame(table, spec)
        if source == "device_daily":
            # Valid individual counts can still overflow the browser's exact
            # integer range when a query sums multiple days.
            if any(type(v) is int and abs(v) > daily_view.MAX_SAFE
                   for row in data["rows"] for v in row.values()):
                raise Rejected(400, "设备日表合计超出精确整数范围，请缩小查询范围")
            data["coverage"] = table["coverage"]
        else:
            data["coverage"] = {k: table[k] for k in (
                "producer", "revision", "grain", "input_snapshot", "generated_ms", "partial")}
        lineage = dataset_lineage.frame_lineage(
            name, source, name, table, spec, data, {}, {}, {}, None)
        return data, version, dataset_lineage.attach_snapshot(lineage, version)

    def read(self, entry):
        start=time.monotonic()
        if not isinstance(entry,dict) or entry.keys()-{"dataset","params","transform","refId"}:
            raise ValueError
        name=entry.get("dataset")
        if not isinstance(name,str) or not re.fullmatch("[a-z][a-z0-9_]{0,63}",name):
            raise ValueError
        params=params_for(entry.get("params",{}))
        requested=dict(params)
        spec=entry.get("transform",{})
        if not isinstance(spec,dict):
            raise ValueError
        side={}
        status=200
        if name in self.extensions or name in self.daily_views:
            source = "device_daily" if name in self.daily_views else "extension"
            data, version, lineage = self.read_local_table(name, params, spec, source)
        elif name in NATIVE:
            if spec:
                raise Rejected(400,"Rust 事件请使用原生过滤或聚合参数，不能对部分分页再做全量分析")
            source="rust"
            # The first successful Master request pins the remaining queries.
            # A concurrent commit yields a per-panel 409, never a mixed batch.
            token=params.pop("snapshot","current")
            if self.native_version is not None:
                if token not in ("current",self.native_version):
                    raise Rejected(409,"同一批查询不能混用不同的 Rust 快照")
                token=self.native_version
            key=(name,tuple(sorted(params.items())))
            if key not in self.native_results:
                result=self.master.read(name,{**params,"snapshot":token})
                if token!="current" and result["snapshot"]!=token:
                    raise Rejected(409,"Rust 快照已变化，请重新读取该批数据")
                self.native_version=result["snapshot"]
                self.native_results[key]=result
            data=self.native_results[key]
            version=data["snapshot"]
            lineage=dataset_lineage.native_lineage(
                name,NATIVE[name][0],version,params,requested,data
            )
        else:
            custom=self.definitions.get(name)
            chain=(custom.get("chain") or [custom["from"],name]) if custom else None
            target_name=chain[0] if custom else name
            if custom:
                if spec.keys()-{"limit","offset"}:
                    raise Rejected(400,"本地命名数据集只接受范围与分页参数")
            frame=board_frames.FRAMES.get(target_name)
            source=frame["source"] if frame else name
            if source not in VIEWS:
                raise Rejected(404,"没有这个数据集")
            # Text is opt-in on the selected project document only. Never read it for a derived table.
            if (params.get("messages")=="1" or params.get("usage_timeline")=="1") and name!="projects":
                raise ValueError
            names=[]
            applied_defaults={}
            side_lineage={}
            original_frame=None
            main_spec=None
            main_target=None
            if frame:
                if "include" in params or ("source" in params and source=="team"):
                    raise ValueError
                for key in ("limit","offset"):
                    if key in params:
                        if key in spec or not re.fullmatch("[0-9]{1,9}",params[key]):
                            raise ValueError
                        spec={**spec,key:int(params.pop(key))}
                names=[target_name]
            elif spec:
                raise Rejected(400,"请选择结构化表再执行转换")
            elif "include" in params:
                names=params.pop("include").split(",")
                if len(names)>16 or len(names)!=len(set(names)) or (source=="team" and "source" in params):
                    raise ValueError
            for target in names:
                definition=board_frames.FRAMES.get(target)
                if (not definition or definition["source"]!=source or
                        not set(definition.get("required",())).issubset(params)):
                    raise ValueError
                for k,v in definition.get("defaults",{}).items():
                    if k=="review" and "session" in params:
                        continue
                    if k in params and params[k]!=v:
                        raise ValueError
                    if k not in requested:
                        applied_defaults.setdefault(target,{})[k]=v
                    params[k]=v
            if source == "directory" and "archived" in params:
                if name != "project_summary":
                    raise ValueError
                if params["archived"] == "0":
                    params.pop("archived")
            expected=params.pop("snapshot",None)
            usage = "project_usage" in names
            key=(source,tuple(sorted(params.items())),usage)
            if key not in self.snapshots:
                if usage and (self.server.codex_home / "state_5.sqlite").is_file():
                    self.index.prepare_usage(self.server.codex_home)
                raw=read_source(self,source,params)
                if usage:
                    import project_usage
                    scoped = project_usage.attach(self, raw) if self.index.usage is not None else raw
                    table = board_frames.make_frame("project_usage", scoped)
                    self.frames[key,"project_usage"] = table
                    version = digest([raw,table])
                else:
                    version = digest(raw,source)
                self.snapshots[key]=(raw,version)
            raw,version=self.snapshots[key]
            source_version=version
            if custom:
                version=named_datasets.snapshot_version(
                    source_version,self.definitions,chain,digest)
            if expected is not None and expected!=version:
                raise Rejected(409,"数据快照已变化，请从第一页重新查询")
            effective=dict(params)
            if raw is None and source=="analytics":
                data={"loading":True}
                status=202
            else:
                data=raw
                for target in names:
                    if (key,target) not in self.frames:
                        scoped=raw
                        if target=="project_summary" and params.get("archived")=="1":
                            scoped={**raw, "include_archived":True}
                        if target=="project_list" and "project" in params:
                            scoped={**raw,"projects":[p for p in raw["projects"] if p["id"]==params["project"]]}
                        self.frames[key,target]=board_frames.make_frame(target,scoped)
                    side[target]=self.frames[key,target]
                if frame:
                    original=side.pop(target_name)
                    trace=None
                    if custom:
                        try:
                            data,trace=named_datasets.run_chain(
                                query_frame,key,chain,self.definitions,original,spec,self.derived)
                        except named_datasets.TooLarge as exc:
                            raise Rejected(422,str(exc)) from None
                        except ValueError:
                            raise Rejected(400,"转换字段、类型或请求规模无效，请检查数据集定义") from None
                    else:
                        try:
                            data=query_frame(original,spec)
                        except ValueError:
                            raise Rejected(400,"转换字段、类型或请求规模无效，请检查数据集定义") from None
                    data["coverage"]=original.get("coverage",{})
                    original_frame=original
                    main_spec=spec
                    main_target=target_name
                for target in side:
                    side_lineage[target]=dataset_lineage.side_frame_lineage(
                        target,source,side[target],requested,effective,
                        applied_defaults.get(target,{}),
                        project_scoped=(target=="project_list" and "project" in effective)
                    )
            if frame and original_frame is not None:
                if custom:
                    lineage=named_datasets.lineage(
                        name,source,main_target,original_frame,chain,self.definitions,trace,
                        requested,effective,applied_defaults.get(main_target,{}),side_lineage
                    )
                else:
                    lineage=dataset_lineage.frame_lineage(
                        name,source,main_target,original_frame,main_spec,data,
                        requested,effective,applied_defaults.get(main_target,{}),
                        custom,side_lineage
                    )
                lineage=dataset_lineage.attach_snapshot(lineage,source_version)
            else:
                defaults_union={}
                for target in names:
                    defaults_union.update(applied_defaults.get(target,{}))
                lineage=dataset_lineage.document_lineage(
                    source,version,name,data,requested,effective,
                    frame_defaults=defaults_union,frames=side_lineage,
                    loading=status==202
                )
        meta=dict(source=source,snapshot=version,elapsed_ms=round((time.monotonic()-start)*1000,2),
                  lineage=lineage)
        if source in ("projects", "directory"):
            meta["codex_index"] = self.index.engine
        if source == "analytics" and status == 200:
            if self.history_engine:
                meta["codex_index"] = self.history_engine
        result=dict(schema_version=SCHEMA,dataset=name,data=data,meta=meta)
        if side:
            result["frames"]=side
        return status,result

    def execute(self,entry):
        try:
            return self.read(entry)
        except (MasterError,Rejected) as exc:
            return exc.status,{"error":str(exc)}
        except KeyError:
            return 404,{"error":"项目、会话或工单已不可用"}
        except (ValueError,OverflowError,RecursionError):
            return 400,{"error":"数据集名称、参数或转换格式无效"}
        except daily_view.NotReceived:
            return 503, {"error":"设备日表尚未收到完整上报", "code":"daily_not_received"}
        except MissingDirectory:
            return 503, {"error":"未找到 Codex 会话索引", "code":"codex_index_missing"}
        except IndexUnavailable:
            return 503,{"error":"Codex 索引读取失败，请检查 Master 版本和本机来源"}
        except (OSError,sqlite3.Error,SourceUnavailable):
            return 503,{"error":"本机来源暂不可读，请检查连接和索引"}

    def batch(self,payload):
        if not isinstance(payload,dict) or set(payload)!={"queries"}:
            raise ValueError
        entries=payload["queries"]
        if not isinstance(entries,list) or not 1<=len(entries)<=16:
            raise ValueError
        refs=set()
        for entry in entries:
            ref=entry.get("refId") if isinstance(entry,dict) else None
            if not isinstance(ref,str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,32}",ref) or ref in refs:
                raise ValueError
            refs.add(ref)
        results={}
        for entry in entries:
            status,result=self.execute(entry)
            results[entry["refId"]]={**result,"status":status}
        return {"schema_version":SCHEMA,"results":results}


def handle_get(server,url):
    try:
        request=Request(server)
        if url.path==BASE and not url.query:
            return 200,catalog(request.master,request.definitions,request.extensions,request.daily_views)
        legacy=url.path in LEGACY
        name=LEGACY[url.path] if legacy else url.path.removeprefix(BASE+"/")
        status,result=request.execute({"dataset":name,"params":from_query(url.query)})
        return status,result["data"] if legacy and status<300 else result
    except (ValueError,OverflowError,RecursionError):
        return 400,{"error":"数据集查询参数无效"}


def decode(raw):
    def unique(pairs):
        obj={}
        for k,v in pairs:
            if k in obj:
                raise ValueError
            obj[k]=v
        return obj
    def invalid(_):
        raise ValueError
    return json.loads(raw.decode("utf-8"),object_pairs_hook=unique,parse_constant=invalid)
