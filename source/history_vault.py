"""Private local snapshots. The browser receives counts, never names, keys or messages."""
import argparse
from collections import Counter
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import threading
import time

from library import default_path

AGENTS = ("cursor", "codex", "dsh")
CHUNK = 2 * 1024 * 1024
ID = re.compile(r"[0-9]{20}-[0-9a-f]{64}")
BLOCK = re.compile(r"[0-9a-f]{64}")
INTERVAL = 900


def digest(data):
    return sha256(data).hexdigest()


def private(folder):
    if os.name != "posix":
        raise OSError("Vault requires POSIX private storage and locking")
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    if folder.is_symlink() or folder.stat().st_uid != os.getuid():
        raise ValueError("unsafe directory")
    folder.chmod(0o700)
    return folder


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def reader(path):
    # Never use immutable mode when live records may still be in the WAL.
    wal = path.with_name(path.name + "-wal")
    if path.is_symlink() or wal.is_symlink() or path.with_name(path.name+"-shm").is_symlink():
        raise ValueError("unsafe source")
    opts = "?mode=ro" if wal.exists() else "?mode=ro&immutable=1"
    db = sqlite3.connect(path.absolute().as_uri()+opts, uri=True, timeout=2)
    db.execute("PRAGMA query_only=ON")
    return db


def check_sqlite(db):
    if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
        raise ValueError("sqlite integrity")


def copy_db(path, target, ide):
    with closing(reader(path)) as src, closing(sqlite3.connect(target)) as dst:
        src.execute("BEGIN")
        if ide:
            # Project the conversation tables alone. ItemTable may contain app/account state.
            for name, where in [("composerHeaders",""), ("cursorDiskKV",
                    " WHERE key GLOB 'composer*:*' OR key GLOB 'bubbleId:*' OR key GLOB 'agentKv:*'"
                    " OR key GLOB 'checkpointId:*' OR key GLOB 'ofsContent:*'")]:
                result = src.execute("SELECT * FROM "+name+where)
                cols = ['"'+col[0].replace('"','""')+'"' for col in result.description]
                dst.execute("CREATE TABLE "+name+" ("+",".join(cols)+")")
                dst.executemany("INSERT INTO "+name+" VALUES ("+",".join("?"*len(cols))+")", result)
            dst.commit()
        else:
            src.backup(dst)
            dst.execute("SELECT count(*) FROM blobs").fetchone()
        dst.execute("PRAGMA journal_mode=DELETE")
        check_sqlite(dst)


def regular_files(base, accept):
    def fail(error):
        raise error
    for folder, dirs, files in os.walk(base, onerror=fail):
        dirs[:] = [d for d in dirs if not (Path(folder)/d).is_symlink()]
        for name in files:
            path = Path(folder)/name
            if accept(path.relative_to(base)) and not path.is_symlink() and path.is_file():
                yield path


def roots():
    cursor = Path(os.environ.get("CURSOR_HOME",Path.home()/".cursor")).expanduser()
    ide = Path(os.environ.get("CURSOR_STATE_DB",
        Path.home()/"Library/Application Support/Cursor/User/globalStorage/state.vscdb")).expanduser()
    codex = Path(os.environ.get("CODEX_HOME",Path.home()/".codex")).expanduser()
    dsh = Path(os.environ.get("DSH_HOME",Path.home()/".dsh")).expanduser()
    return {"cursor":{"ide":ide, "acp":cursor/"acp-sessions","cli":cursor/"chats",
                      "transcripts":cursor/"projects"},
            "codex":{"sessions":codex/"sessions","archive":codex/"archived_sessions"},
            "dsh":{"sessions":dsh/"sessions"}}


def accepts(agent, group, p):
    if group in ("acp","cli"):
        return len(p.parts)==(2 if group=="acp" else 3) and p.name in ("store.db","meta.json")
    if group=="transcripts":
        return len(p.parts)>=3 and p.parts[1]=="agent-transcripts" and p.suffix in (".jsonl",".md")
    return p.name.startswith("rollout-" if agent=="codex" else "session.v4.jsonl") and p.suffix in (".jsonl",".zst",".zstd")


def identities(db):
    return {digest(row[0].encode()) for row in db.execute(
        "SELECT composerId FROM composerHeaders UNION SELECT substr(key,14) FROM cursorDiskKV "
        "WHERE key GLOB 'composerData:*'") if row[0]}


def discover(agent, group, base):
    if base.is_symlink() or not (base.is_file() if group=="ide" else base.is_dir()):
        return None
    if group=="ide":
        with closing(reader(base)) as db:
            return {"ide/history.sqlite":base}, identities(db)
    files = {}
    ids = set()
    for p in regular_files(base, lambda rel: accepts(agent,group,rel)):
        rel = p.relative_to(base)
        files[group+"/"+rel.as_posix()] = p
        if group in ("acp","cli"):
            uid = rel.parent.as_posix()
        elif group=="transcripts":
            uid = rel.parts[2]
        elif agent=="codex":
            uid = p.name.split(".jsonl")[0]
        else:
            uid = rel.parent.as_posix()
        ids.add(digest(uid.encode()))
    return files, ids


def fingerprint(path):
    paths = [path]
    if path.name=="store.db" or path.suffix==".vscdb":
        wal=path.with_name(path.name+"-wal")
        if wal.exists():
            paths.append(wal)
    return [[s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns] for s in (p.stat() for p in paths)]


def archive_file(path, blocks):
    hashes, size = [], 0
    with path.open("rb") as f:
        while chunk := f.read(CHUNK):
            key = digest(chunk)
            target = blocks/key
            if not target.exists():
                atomic(target, chunk)
            elif target.is_symlink() or digest(target.read_bytes())!=key:
                raise ValueError("damaged object")
            size += len(chunk)
            hashes.append(key)
    return dict(chunks=hashes, size=size)


def export_messages(folder):
    # Preserve originals alongside an independently readable, best-effort JSONL view.
    total = 0
    for p in [folder/"ide/history.sqlite", *folder.glob("acp/*/store.db"), *folder.glob("cli/*/*/store.db")]:
        if not p.is_file():
            continue
        ide=p.suffix==".sqlite"
        with closing(reader(p)) as db, p.with_suffix(".messages.jsonl").open("x",encoding="utf-8") as out:
            query = ("SELECT key,value FROM cursorDiskKV WHERE key GLOB 'bubbleId:*'" if ide
                     else "SELECT rowid,data FROM blobs")
            for key,raw in db.execute(query):
                try:
                    record = json.loads(raw)
                except (ValueError,TypeError,RecursionError):
                    continue
                if not isinstance(record,dict):
                    continue
                if ide:
                    text = record.get("text")
                    if not text:
                        continue
                    row = dict(key=key, type=record.get("type"), time=record.get("createdAt"), text=text)
                else:
                    if not record.get("role") or "content" not in record:
                        continue
                    row = dict(row=key,role=record["role"],content=record["content"])
                out.write(json.dumps(row, ensure_ascii=True)+"\n")
                total+=1
    return total


def readable_index(folder):
    """Build private, script-free HTML. Never serve this directory through Apollo."""
    from html import escape
    from urllib.parse import quote
    base=folder/"readable"
    base.mkdir(mode=0o700)
    style="""<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'"><title>Cursor · 本机恢复</title>
    <style>body{max-width:980px;margin:60px auto;font:16px/1.65 system-ui;color:#222420}
    a{color:#a83400;text-underline-offset:4px}small{color:#666}li,article{padding:12px 0;border-bottom:1px solid #ddd}
    pre{white-space:pre-wrap;overflow-wrap:anywhere;font:15px/1.7 system-ui}ol{padding-left:2em}</style>"""
    links=[]
    names={}
    ide=folder/"ide/history.sqlite"
    if ide.exists():
        with closing(reader(ide)) as db:
            for key,raw in db.execute("SELECT substr(key,14),value FROM cursorDiskKV WHERE key GLOB 'composerData:*'"):
                try:
                    names[key]=json.loads(raw).get("name")
                except (ValueError,TypeError,AttributeError):
                    pass
    for p in sorted(folder.glob("**/*.messages.jsonl")):
        kind=p.relative_to(folder).parts[0]
        title=None
        meta=p.with_name("meta.json")
        if meta.is_file():
            try:
                title=json.loads(meta.read_bytes()).get("title")
            except (ValueError,TypeError,AttributeError):
                pass
        handles={}
        with p.open(encoding="utf-8") as stream:
            for line in stream:
                row=json.loads(line)
                uid=row.get("key","").split(":",2)[1] if kind=="ide" else p.parent.name
                if uid not in handles:
                    dest=base/("%04d.html"%(len(links)+1))
                    name=str((names.get(uid) if kind=="ide" else title) or "未命名会话")
                    display=escape(kind.upper()+" · "+name+" · "+uid[:8])
                    links.append('<li><a href="readable/'+dest.name+'">'+display+'</a></li>')
                    dest.write_text(style+'<a href="../index.html">全部会话</a><h2>'+display+'</h2>',encoding="utf-8")
                    handles[uid]=dest
                content=row.get("text",row.get("content"))
                if isinstance(content,list):
                    content="\n".join(x.get("text","") if isinstance(x,dict) and isinstance(x.get("text"),str)
                                      else "[结构化片段，见原始导出]" for x in content)
                role=row.get("role") or {1:"用户",2:"助手"}.get(row.get("type"),"消息")
                with handles[uid].open("a",encoding="utf-8") as f:
                    f.write("<article><b>"+escape(str(role))+"</b> <small>"+escape(str(row.get("time") or ""))+
                            "</small><pre>"+escape(str(content))+"</pre></article>")
    raw=['<li><a href="'+quote(p.relative_to(folder).as_posix())+'">'+escape(p.name)+'</a></li>'
         for p in sorted((folder/"transcripts").rglob("*")) if p.is_file()]
    with (folder/"index.html").open("x",encoding="utf-8") as f:
        f.write(style+"<h1>Cursor · 本机恢复</h1><p>仅展示可解析的消息片段。按数据库读取顺序排列，可能包含分支、重复或缺失。完整存储见同目录的数据库与转录文件。</p>"
                +"<h2>会话片段 · "+str(len(links))+"</h2><ol>"+"".join(links)+"</ol><h2>转录原件</h2><ol>"+"".join(raw)+"</ol>")


class Vault:
    def __init__(self, home=None, locations=None):
        self.home = private(home or default_path().parent/"history-vault")
        self.locations = locations or roots()
        self.blocks = private(self.home/"objects")

    @contextmanager
    def locked(self):
        import fcntl  # Read-only history adapters also run without Unix locking.
        with (self.home/"lock").open("a") as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            yield

    def directory(self,agent):
        if agent not in AGENTS:
            raise ValueError("agent")
        return private(self.home/agent)

    def versions(self,agent):
        return sorted((p.stem for p in self.directory(agent).glob("*.json") if ID.fullmatch(p.stem)),reverse=True)

    def manifest(self,agent,snap):
        if not ID.fullmatch(snap):
            raise ValueError("snapshot")
        raw = (self.directory(agent)/(snap+".json")).read_bytes()
        if digest(raw)!=snap.split("-")[1]:
            raise ValueError("manifest checksum")
        data=json.loads(raw)
        if data["agent"]!=agent or data["schema"]!=1:
            raise ValueError("manifest schema")
        return data

    def inspect(self,agent,previous):
        files,groups={},{}
        for group,base in self.locations[agent].items():
            found=discover(agent,group,base)
            before=previous.get("groups",{}).get(group,{})
            if found is None:
                groups[group]=dict(online=False,keys=[],count=0,missing=None,files=0)
                continue
            subset,keys=found
            files.update(subset)
            groups[group]=dict(online=True,keys=sorted(keys),count=len(keys),files=len(subset),
                               missing=len(set(before.get("keys",[]))-keys))
        return files,groups

    def capture(self,agent):
        with self.locked():
            versions=self.versions(agent)
            prev=self.manifest(agent,versions[0]) if versions else {}
            files,groups=self.inspect(agent,prev)
            if not files or any(not g["online"] and prev.get("groups",{}).get(k,{}).get("online")
                                for k,g in groups.items()):
                raise FileNotFoundError("source offline")
            items={}
            with tempfile.TemporaryDirectory(dir=self.home) as tmp:
                for name,path in sorted(files.items()):
                    tag=fingerprint(path)
                    old=prev.get("items",{}).get(name)
                    if old and old["version"]==tag and all((self.blocks/k).is_file() for k in old["chunks"]):
                        items[name]=old
                        continue
                    ide=name=="ide/history.sqlite"
                    if ide or path.name=="store.db":
                        temp=Path(tmp)/"source.db"
                        copy_db(path,temp,ide)
                        if ide:
                            with closing(reader(temp)) as db:
                                if identities(db)!=set(groups["ide"]["keys"]):
                                    raise OSError("changed while reading")
                        item=archive_file(temp,self.blocks)
                        temp.unlink()
                    else:
                        item=archive_file(path,self.blocks)
                    if tag!=fingerprint(path):
                        raise OSError("changed while reading")
                    items[name]=dict(item,version=tag)
            if items==prev.get("items") and all(g["keys"]==prev["groups"][k]["keys"] for k,g in groups.items()):
                return versions[0]
            prior=prev.get("items",{})
            changes=sum(v["chunks"]!=prior.get(k,{}).get("chunks") for k,v in items.items())
            data=dict(schema=1,agent=agent,created=int(time.time()*1000),groups=groups,items=items,
                      changed=changes,removed=len(set(prior)-set(items)))
            raw=json.dumps(data,sort_keys=True,separators=(",",":")).encode()
            snap=datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S%f")+"-"+digest(raw)
            atomic(self.directory(agent)/(snap+".json"),raw)
            return snap

    def extract(self,agent,snap,export=False):
        with self.locked():
            data=self.manifest(agent,snap)
            (self.directory(agent)/(snap+".verified")).unlink(missing_ok=True)
            with tempfile.TemporaryDirectory(dir=self.home) as tmp:
                output=Path(tmp)/"data"
                output.mkdir(mode=0o700)
                for name,item in data["items"].items():
                    rel=Path(name)
                    if rel.is_absolute() or ".." in rel.parts or rel.parts[0] not in self.locations[agent]:
                        raise ValueError("path")
                    target=output/rel
                    target.parent.mkdir(parents=True,exist_ok=True)
                    with target.open("xb") as f:
                        for key in item["chunks"]:
                            if not BLOCK.fullmatch(key) or (self.blocks/key).is_symlink():
                                raise ValueError("object")
                            chunk=(self.blocks/key).read_bytes()
                            if digest(chunk)!=key:
                                raise ValueError("object checksum")
                            f.write(chunk)
                    if target.stat().st_size!=item["size"]:
                        raise ValueError("size")
                    if target.suffix in (".db",".sqlite"):
                        with closing(reader(target)) as db:
                            check_sqlite(db)
                    if not export:
                        target.unlink()
                result=dict(files=len(data["items"]),verified=int(time.time()*1000))
                if export:
                    result["messages"]=export_messages(output) if agent=="cursor" else 0
                    if agent=="cursor":
                        readable_index(output)
                    name=agent+"-"+snap[:20]+"-"+os.urandom(5).hex()
                    dest=private(self.home/"exports")/name
                    output.rename(dest)
                    result["export"]=name
                atomic(self.directory(agent)/(snap+".verified"),str(result["verified"]).encode())
                return result

    def report(self,agent):
        versions=self.versions(agent)
        valid=[]
        broken=0
        for snap in versions:
            try:
                valid.append((snap,self.manifest(agent,snap)))
            except (OSError,ValueError):
                broken+=1
        latest=valid[0][1] if valid else {}
        try:
            files,groups=self.inspect(agent,latest)
        except (OSError,sqlite3.Error,ValueError):
            files,groups={},{}
        prior=latest.get("items",{})
        for k,g in groups.items():
            g.pop("keys")
            g["protected"]=latest.get("groups",{}).get(k,{}).get("files",0)
            g["changed"]=sum(fingerprint(p)!=prior.get(n,{}).get("version") for n,p in files.items() if n.startswith(k+"/"))
            g["absent"]=sum(n.startswith(k+"/") and n not in files for n in prior) if g["online"] else None
        rows=[]
        for snap,data in valid:
            marker=self.directory(agent)/(snap+".verified")
            try:
                verified=int(marker.read_text())
            except FileNotFoundError:
                verified=None
            rows.append(dict(id=snap,created=data["created"],changed=data["changed"],removed=data["removed"],
                             missing=sum(g["missing"] or 0 for g in data["groups"].values()),
                             files=len(data["items"]),size=sum(r["size"] for r in data["items"].values()),
                             verified=verified))
        return dict(agent=agent,groups=groups,versions=rows,broken=broken,auto=(self.directory(agent)/"auto").exists())

    def execute(self,agent,action,snap=None,scheduled=False):
        folder=self.directory(agent)
        if action=="status":
            return self.report(agent)
        if action in ("enable","pause"):
            if action=="enable":
                atomic(folder/"auto",b"on")
            else:
                (folder/"auto").unlink(missing_ok=True)
            return dict(auto=action=="enable")
        if action=="capture":
            snap=self.capture(agent)
            # A scheduled no-op should not reconstruct gigabytes every 15 minutes.
            if scheduled and (folder/(snap+".verified")).is_file():
                return dict(id=snap,unchanged=True)
        elif action not in ("verify","export"):
            raise ValueError("action")
        if not snap:
            versions=self.versions(agent)
            if not versions:
                raise FileNotFoundError("snapshot")
            snap=versions[0]
        return dict(id=snap,**self.extract(agent,snap,action=="export"))


class Protection:
    """One local job at a time. Only opaque snapshot ids cross the browser boundary."""
    def __init__(self, vault):
        self.vault=vault
        self.lock=threading.Lock()
        self.running=None
        self.last={}

    def report(self,agent):
        try:
            data=self.vault.report(agent)
        except (OSError,sqlite3.Error,ValueError):
            data=dict(agent=agent,groups={},versions=[],auto=(self.vault.directory(agent)/"auto").exists(),
                      error="来源或归档暂不可读，请检查目录、权限和清单完整性。")
        with self.lock:
            return dict(data,running=self.running,last=self.last.get(agent))

    def start(self,agent,action,snap=None,scheduled=False):
        if agent not in AGENTS or action not in ("capture","verify","export","enable","pause"):
            raise ValueError("action")
        if action in ("verify","export") and (not isinstance(snap,str) or not ID.fullmatch(snap)):
            raise ValueError("snapshot")
        with self.lock:
            if self.running:
                return False
            self.running=dict(agent=agent,action=action)
        threading.Thread(target=self.work,args=(agent,action,snap,scheduled),daemon=True).start()
        return True

    def work(self,agent,action,snap,scheduled):
        result=dict(action=action)
        try:
            result.update(self.vault.execute(agent,action,snap,scheduled))
        except BlockingIOError:
            result["error"]="其他归档任务正在执行，请稍后重试。"
        except FileNotFoundError:
            result["error"]="来源离线或所选快照缺失。请检查源目录和归档对象，已有快照仍保留。"
        except (sqlite3.Error, ValueError):
            result["error"]="数据库或归档校验失败，请检查来源或选择较早的快照。"
        except Exception:
            result["error"]="操作未完成，请检查文件是否正在变化、可用空间及本机权限。"
        finally:
            result["finished"]=int(time.time()*1000)
            with self.lock:
                self.last[agent]=result
                self.running=None

    def run(self,stop):
        due={agent:0 for agent in AGENTS}
        while not stop.is_set():
            for agent in AGENTS:
                if not (self.vault.directory(agent)/"auto").exists() or time.monotonic()<due[agent]:
                    continue
                if self.start(agent,"capture",scheduled=True):
                    due[agent]=time.monotonic()+INTERVAL
            stop.wait(5)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description="""Private local snapshots. The browser receives counts, never names, keys or messages.""")
    parser.add_argument("agent",choices=AGENTS)
    parser.add_argument("action",choices=["status","capture","verify","export","enable","pause"])
    parser.add_argument("--snapshot")
    args=parser.parse_args()
    vault=Vault()
    result=vault.execute(args.agent,args.action,args.snapshot)
    print(json.dumps(result,ensure_ascii=False,indent=2))
    if "export" in result:
        print(vault.home/"exports"/result["export"])
