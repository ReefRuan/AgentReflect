// The text editor accepts the same source changes as the row editor. Compare
// everything else, including future fields, against the locked configuration.
use crate::{model::Config, Result};
use toml_edit::{DocumentMut, Item, Table};

pub fn allowed(current: &mut Config, proposed: &Config) -> Result<bool> {
    for (old, next) in current.sources.iter_mut().zip(&proposed.sources) {
        old.path.clone_from(&next.path);
        old.cursor_db.clone_from(&next.cursor_db);
        old.kimi_desktop.clone_from(&next.kimi_desktop);
        old.kimi_legacy.clone_from(&next.kimi_legacy);
        old.enabled = next.enabled;
    }
    Ok(serde_json::to_value(current)? == serde_json::to_value(proposed)?)
}

fn append(doc: &mut DocumentMut, key: &str, table: Table) -> Result<()> {
    // Upgrade the launcher's empty arrays to the normal [[sources]] form.
    // An annotated empty array stays inline to keep its comments.
    let annotated = doc
        .as_table()
        .key(key)
        .and_then(|k| k.leaf_decor().prefix())
        .and_then(|p| p.as_str())
        .is_some_and(|v| v.contains('#'));
    let item = &doc[key];
    if !annotated
        && item.as_array().is_some_and(|a| a.is_empty())
        && !item.to_string().contains('#')
    {
        doc[key] = Item::ArrayOfTables(Default::default());
        if let Some(mut name) = doc.as_table_mut().key_mut(key) {
            name.leaf_decor_mut().clear();
        }
    }
    let item = &mut doc[key];
    if let Some(rows) = item.as_array_of_tables_mut() {
        rows.push(table);
    } else if let Some(array) = item.as_array_mut() {
        array.push(table.into_inline_table());
    } else {
        return Err("invalid table".into());
    }
    Ok(())
}

// Ordinary registration must not reserialize the rest of a hand-edited file.
pub fn patch(raw: &[u8], config: &Config, index: usize, add: bool) -> Result<String> {
    let mut doc = std::str::from_utf8(raw)?.parse::<DocumentMut>()?;
    let source = toml_edit::ser::to_document(&config.sources[index])?.into_table();
    if add {
        append(&mut doc, "sources", source)?;
        append(
            &mut doc,
            "tasks",
            toml_edit::ser::to_document(config.tasks.last().ok_or("task missing")?)?.into_table(),
        )?;
    } else {
        let table = doc["sources"][index]
            .as_table_like_mut()
            .ok_or("source missing")?;
        for key in [
            "path",
            "enabled",
            "cursor_db",
            "kimi_desktop",
            "kimi_legacy",
        ] {
            if let Some(value) = source.get(key) {
                let mut item = value.clone();
                if let (Some(before), Some(after)) =
                    (table.get(key).and_then(Item::as_value), item.as_value_mut())
                {
                    *after.decor_mut() = before.decor().clone();
                }
                table.insert(key, item);
            } else {
                table.remove(key);
            }
        }
    }
    let text = doc.to_string();
    let parsed: Config = toml::from_str(&text)?;
    if serde_json::to_value(parsed)? != serde_json::to_value(config)? {
        return Err("config mismatch".into());
    }
    Ok(text)
}
