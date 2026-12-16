//! Resolve a single, already archive-filtered directory. Private native IDs
//! never cross the public dataset boundary.
use super::{Project, Thread};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::PathBuf;

// Match the client index lexically. Do not resolve or probe user directories.
fn client_path(value: &str) -> PathBuf {
    #[cfg(windows)]
    {
        let path = value
            .strip_prefix(r"\\?\")
            .filter(|s| {
                let b = s.as_bytes();
                b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\'
            })
            .unwrap_or(value);
        PathBuf::from(path.to_ascii_lowercase())
    }
    #[cfg(not(windows))]
    PathBuf::from(value)
}

#[cfg(all(test, windows))]
#[test]
fn drive_spelling_preserves_directory_boundaries() {
    let root = client_path(r"D:\测试\Project");
    assert!(client_path(r"\\?\D:\测试\PROJECT\child").starts_with(&root));
    assert!(!client_path(r"D:\测试\Project2").starts_with(&root));
}

#[derive(Default, Serialize)]
pub(super) struct Ownership {
    // Keep directory order within each project. The first root wins a path tie.
    groups: BTreeMap<String, Vec<String>>,
    children: BTreeMap<String, Vec<String>>,
    conflicts: BTreeMap<String, BTreeSet<String>>,
}

pub(super) fn resolve(
    projects: &[Project],
    threads: &[Thread],
    edges: &[(String, String)],
    include_archived: bool,
) -> Ownership {
    let mut scope = Ownership::default();
    let mut roots: Vec<_> = projects
        .iter()
        .filter_map(|p| {
            let path = p.path.as_deref().filter(|s| !s.is_empty())?;
            Some((client_path(path), p.id.as_str()))
        })
        .collect();
    roots.sort_by_key(|(p, _)| std::cmp::Reverse(p.components().count()));
    let visible = threads
        .iter()
        .filter(|t| include_archived || t.archived == 0);
    let by_id: HashMap<_, _> = visible.clone().map(|t| (t.id.as_str(), t)).collect();
    for (parent, child) in edges {
        if by_id
            .get(child.as_str())
            .and_then(|t| t.thread_source.as_deref())
            == Some("subagent")
        {
            scope
                .children
                .entry(parent.clone())
                .or_default()
                .push(child.clone());
        }
    }
    let mut inferred = HashMap::new();
    for thread in visible {
        if !matches!(
            thread.thread_source.as_deref(),
            None | Some("user" | "agent_created_thread")
        ) {
            continue;
        }
        let project = thread
            .project_id
            .as_deref()
            .filter(|p| !p.is_empty())
            .or_else(|| {
                let cwd = thread
                    .cwd
                    .as_deref()
                    .filter(|p| !p.is_empty())
                    .unwrap_or(".");
                *inferred.entry(cwd).or_insert_with(|| {
                    let location = client_path(cwd);
                    roots
                        .iter()
                        .find_map(|(root, id)| location.starts_with(root).then_some(*id))
                })
            });
        if let Some(id) = project {
            scope
                .groups
                .entry(id.to_owned())
                .or_default()
                .push(thread.id.clone());
        }
    }
    // Traverse each owning project independently. A shared descendant and
    // its children remain ambiguous even when the graph contains cycles.
    let mut owners: HashMap<&str, BTreeSet<&str>> = HashMap::new();
    for (project, group) in &scope.groups {
        let mut pending: Vec<_> = group
            .iter()
            .filter(|id| scope.children.contains_key(*id))
            .collect();
        while let Some(id) = pending.pop() {
            let explicit = by_id[id.as_str()].project_id.as_deref().unwrap_or("");
            if !explicit.is_empty() && explicit != project {
                continue;
            }
            if owners.entry(id).or_default().insert(project) {
                if let Some(children) = scope.children.get(id) {
                    pending.extend(children);
                }
            }
        }
    }
    for (id, projects) in owners {
        if projects.len() > 1 {
            scope.conflicts.insert(
                id.to_owned(),
                projects.into_iter().map(str::to_owned).collect(),
            );
        }
    }
    scope
}
