//! Produce a private ext_ table offline. Programs must be explicitly named
//! by the local operator. Neither the recipe nor an HTTP caller selects code.
mod program;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    io::{Read, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Field {
    name: String,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Recipe {
    version: u32,
    name: String,
    producer: String,
    revision: u64,
    grain: String,
    dataset: String,
    fields: Vec<Field>,
    transform: Transform,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Transform {
    GroupSum { group: String, value: String },
    Python,
    Program,
}

fn identifier(name: &str) -> bool {
    name.len() <= 48
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn validate(schema: &Recipe, rows: &[Value]) -> Result<()> {
    let mut names = HashSet::new();
    if schema.version != 1
        || !schema.name.strip_prefix("ext_").is_some_and(identifier)
        || ![&schema.name, &schema.producer, &schema.grain]
            .iter()
            .all(|s| identifier(s))
        || !(1..1 << 53).contains(&schema.revision)
        || !(1..=128).contains(&schema.fields.len())
        || rows.len() > 10_000
    {
        return Err("invalid extension schema or row count".into());
    }
    for f in &schema.fields {
        if !identifier(&f.name)
            || !names.insert(&f.name)
            || !matches!(f.kind.as_str(), "integer" | "number" | "string" | "boolean")
        {
            return Err("invalid field declaration".into());
        }
    }
    for row in rows {
        let values = row.as_object().ok_or("expected object row")?;
        if values.len() != names.len() {
            return Err("unexpected columns".into());
        }
        for f in &schema.fields {
            let cell = values.get(&f.name).ok_or("missing field")?;
            if cell.is_null() {
                continue;
            }
            let valid = match f.kind.as_str() {
                "string" => cell.as_str().is_some_and(|s| s.chars().count() <= 65_536),
                "boolean" => cell.is_boolean(),
                "integer" => cell
                    .as_i64()
                    .is_some_and(|v| v.unsigned_abs() <= 1_000_000_000_000_000_000),
                "number" => cell
                    .as_f64()
                    .is_some_and(|v| v.is_finite() && v.abs() <= 1e18),
                _ => false,
            };
            if !valid {
                return Err("invalid extension cell".into());
            }
        }
    }
    Ok(())
}

fn group_sum(rows: &[Value], group: &str, value: &str) -> Result<Vec<Value>> {
    if group == value {
        return Err("duplicate output field".into());
    }
    let mut sums = BTreeMap::<&str, Option<i64>>::new();
    for row in rows {
        let key = row[group].as_str().ok_or("expected string group")?;
        let sum = sums.entry(key).or_default();
        let amount = row.get(value).ok_or("missing measure")?;
        if !amount.is_null() {
            let n = amount.as_i64().ok_or("expected integer measure")?;
            *sum = Some(sum.unwrap_or(0).checked_add(n).ok_or("sum overflow")?);
        }
    }
    Ok(sums
        .into_iter()
        .map(|(key, sum)| json!({(group):key,(value):sum}))
        .collect())
}

fn load(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    if !path.is_file() {
        return Err("expected regular input".into());
    }
    fs::File::open(path)?
        .take((limit + 1) as u64)
        .read_to_end(&mut data)?;
    if data.len() > limit {
        return Err("input too large".into());
    }
    Ok(data)
}

// Counts can be scalar or indexed by project, role or source. Unknown
// representations are not evidence of complete coverage.
fn has_gap(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.values().any(has_gap),
        _ => value.as_u64() != Some(0),
    }
}

fn partial_coverage(coverage: &Value) -> bool {
    let Some(fields) = coverage.as_object() else {
        return true;
    };
    fields.is_empty()
        || fields.get("partial").is_some_and(|v| v != false)
        || fields.get("dsh").is_some_and(|v| v != "ready")
        || fields.get("sources").is_some_and(|v| {
            v.as_object()
                .is_none_or(|s| s.is_empty() || s.values().any(|state| state != "ready"))
        })
        || [
            "invalid_values",
            "ambiguous_sessions",
            "missing_projects",
            "unknown_date",
            "unknown_dates",
            "unreachable",
            "unreachable_by_project",
        ]
        .iter()
        .any(|k| fields.get(*k).is_some_and(has_gap))
}

// Resolve aliases (including hard links) before invoking any external producer.
fn check_destination(output: &Path, args: &[String]) -> Result<()> {
    if output.is_symlink() {
        return Err("output cannot be a symlink".into());
    }
    if output.try_exists()? {
        #[cfg(unix)]
        let dest = output.metadata()?;
        #[cfg(windows)]
        let dest = win_local::id(&fs::File::open(output)?)?;
        for source in args[..2].iter().chain(args.get(4)) {
            #[cfg(unix)]
            let same = {
                let input = fs::metadata(source)?;
                (input.dev(), input.ino()) == (dest.dev(), dest.ino())
            };
            #[cfg(windows)]
            let same = win_local::id(&fs::File::open(source)?)? == dest;
            if same {
                return Err("output aliases a protected input".into());
            }
        }
    }
    Ok(())
}

fn publish(path: &Path, doc: Value, spec: &Recipe) -> Result<()> {
    let data = serde_json::to_vec(&doc)?;
    if data.len() > MAX_BYTES {
        return Err("output too large".into());
    }
    if path.is_symlink() {
        return Err("output cannot be a symlink".into());
    }
    if path.try_exists()? {
        let old: Value = serde_json::from_slice(&load(path, MAX_BYTES)?)?;
        if old.as_object().is_none_or(|fields| fields.len() != 11)
            || !old["partial"].is_boolean()
            || !old["generated_ms"].is_u64()
            || !old["input_snapshot"].is_string()
        {
            return Err("destination is not a previous output".into());
        }
        validate(spec, old["rows"].as_array().ok_or("invalid previous rows")?)?;
        if [
            "version",
            "name",
            "producer",
            "fields",
            "revision",
            "grain",
            "recipe_sha256",
        ]
        .iter()
        .any(|k| old[*k] != doc[*k])
        {
            return Err("recipe or schema changed; publish to a new destination".into());
        }
    }
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    #[cfg(windows)]
    win_local::require_private(path.parent().ok_or("missing parent")?)?;
    let mut file = options.write(true).create_new(true).open(&tmp)?;
    let result = file
        .write_all(&data)
        .and_then(|()| file.sync_all())
        .and_then(|()| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    Ok(result?)
}

fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if !matches!(args.len(), 3 | 5) {
        return Err("agentreflect-transform RECIPE INPUT.json OUTPUT.json [--python SCRIPT.py | --program EXECUTABLE]".into());
    }
    let destination = Path::new(&args[2]);
    check_destination(destination, &args)?;
    let spec: Recipe = serde_json::from_slice(&load(Path::new(&args[0]), 65536)?)?;
    validate(&spec, &[])?;
    let input: Value = serde_json::from_slice(&load(Path::new(&args[1]), 16 * 1024 * 1024)?)?;
    let data = &input["data"];
    let rows = data["rows"].as_array().ok_or("expected dataset rows")?;
    let snapshot = input["meta"]["snapshot"]
        .as_str()
        .ok_or("missing snapshot")?;
    if input["dataset"] != spec.dataset
        || data["total"].as_u64() != Some(rows.len() as u64)
        || data.get("next_offset") != Some(&Value::Null)
        || data["truncated"] == true
        || !(32..=64).contains(&snapshot.len())
        || !snapshot
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("expected a complete matching dataset and snapshot".into());
    }
    let result = match (&spec.transform, &args[3..]) {
        (Transform::GroupSum { group, value }, []) => group_sum(rows, group, value)?,
        (Transform::Python, [flag, path]) if flag == "--python" => {
            let mut command = std::process::Command::new("python3");
            command
                .args(["-I", "-B"])
                .arg(Path::new(path).canonicalize()?);
            program::execute(&mut command, serde_json::to_vec(rows)?)?
        }
        (Transform::Program, [flag, path]) if flag == "--program" => {
            let mut command = std::process::Command::new(Path::new(path).canonicalize()?);
            program::execute(&mut command, serde_json::to_vec(rows)?)?
        }
        _ => return Err("explicit local program and recipe must agree".into()),
    };
    validate(&spec, &result)?;
    let partial = partial_coverage(&data["coverage"]);
    check_destination(destination, &args)?;
    // Hash the typed recipe, excluding private paths and formatting differences.
    let recipe_sha256 = agentreflect_collector::sha256_hex(&serde_json::to_vec(&spec)?);
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    publish(
        destination,
        json!({"version":1,"name":spec.name,"revision":spec.revision,"grain":spec.grain,
        "producer":spec.producer,"recipe_sha256":recipe_sha256,"fields":spec.fields,"input_snapshot":snapshot,"generated_ms":stamp,"partial":partial,"rows":result}),
        &spec,
    )
}

fn main() {
    if let Err(err) = run() {
        eprintln!("agentreflect-transform: {err}");
        std::process::exit(1)
    }
}
