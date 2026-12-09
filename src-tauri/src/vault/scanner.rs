use crate::config::now_ms;
use crate::vault::{
    ensure_vault_structure, is_ignored_system_rel, load_sync_state, normalize_rel_path,
    save_sync_state, BacklinkItem, FileNode, NoteMeta, SearchHit, StateEntry, VaultIndex,
};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::Path;
use std::sync::OnceLock;
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

pub fn sha256_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("Failed to open {path:?}: {e}"))?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Failed to read {path:?}: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn is_conflict_name(name: &str) -> bool {
    name.contains(".conflict-")
}

pub fn is_markdown_name(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md")
}

pub fn is_pdf_name(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".pdf")
}

pub fn is_book_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".epub")
        || lower.ends_with(".fb2")
        || lower.ends_with(".fb2.zip")
        || lower.ends_with(".txt")
        || lower.ends_with(".mobi")
        || lower.ends_with(".azw3")
        || lower.ends_with(".kf8")
        || lower.ends_with(".cbz")
        || lower.ends_with(".cbr")
        || lower.ends_with(".djvu")
}

fn document_format_label(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".pdf") {
        "PDF документ"
    } else if lower.ends_with(".fb2.zip") || lower.ends_with(".fb2") {
        "Книга FB2"
    } else if lower.ends_with(".epub") {
        "Книга EPUB"
    } else if lower.ends_with(".txt") {
        "Текстовая книга TXT"
    } else if lower.ends_with(".mobi") {
        "Книга MOBI"
    } else if lower.ends_with(".azw3") || lower.ends_with(".kf8") {
        "Книга Kindle"
    } else if lower.ends_with(".cbz") || lower.ends_with(".cbr") {
        "Комикс"
    } else if lower.ends_with(".djvu") {
        "Документ DjVu"
    } else {
        "Документ"
    }
}

pub fn file_modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or_else(now_ms)
}

fn wikilink_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\[\[([^\[\]\n]+?)\]\]").expect("valid wikilink regex"))
}

fn inline_code_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"`[^`\n]*`").expect("valid inline code regex"))
}

fn tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?:^|[\s(\[{,;:])#([\p{L}_][\p{L}\p{N}_\-/]*)").expect("valid tag regex")
    })
}

fn url_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"https?://\S+").expect("valid url regex"))
}

pub struct ParsedNote {
    pub links: Vec<String>,
    pub tags: Vec<String>,
    pub occurrences: Vec<(String, usize, String)>,
    pub snippet: String,
}

pub fn parse_markdown_metadata(content: &str) -> ParsedNote {
    let mut links = Vec::new();
    let mut seen_links = HashSet::new();
    let mut tags = Vec::new();
    let mut seen_tags = HashSet::new();
    let mut occurrences = Vec::new();
    let mut snippet_parts = Vec::new();
    let mut snippet_len = 0usize;

    let mut in_fenced_code = false;

    for (idx, raw_line) in content.lines().enumerate() {
        let line_num = idx + 1;
        let trimmed = raw_line.trim();

        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fenced_code = !in_fenced_code;
            continue;
        }
        if in_fenced_code {
            continue;
        }

        if snippet_len < 160 && !trimmed.is_empty() {
            let clean_snip = trimmed.trim_start_matches('#').trim();
            if !clean_snip.is_empty() {
                snippet_parts.push(clean_snip.to_string());
                snippet_len += clean_snip.len() + 1;
            }
        }

        let without_inline_code = inline_code_regex().replace_all(raw_line, " ");
        let without_urls = url_regex().replace_all(&without_inline_code, " ");

        for cap in wikilink_regex().captures_iter(&without_inline_code) {
            let inner = cap.get(1).map(|m| m.as_str()).unwrap_or("").trim();
            if inner.is_empty() {
                continue;
            }
            let target_before_alias = inner.split('|').next().unwrap_or("").trim();
            let target_note = target_before_alias.split('#').next().unwrap_or("").trim();
            if target_note.is_empty() {
                continue;
            }
            let norm_key = target_note.to_lowercase();
            if seen_links.insert(norm_key) {
                links.push(target_note.to_string());
            }
            occurrences.push((target_note.to_string(), line_num, trimmed.to_string()));
        }

        for cap in tag_regex().captures_iter(&without_urls) {
            if let Some(tag_match) = cap.get(1) {
                let tag = tag_match.as_str().trim_end_matches('/');
                if !tag.is_empty() {
                    let lower = tag.to_lowercase();
                    if seen_tags.insert(lower) {
                        tags.push(tag.to_string());
                    }
                }
            }
        }
    }

    let mut snippet = snippet_parts.join(" ");
    if snippet.chars().count() > 160 {
        snippet = snippet.chars().take(157).collect::<String>() + "...";
    }

    ParsedNote {
        links,
        tags,
        occurrences,
        snippet,
    }
}

pub fn note_title_from_rel(rel_path: &str) -> String {
    let lower = rel_path.to_ascii_lowercase();
    if lower.ends_with(".fb2.zip") {
        let fname = Path::new(rel_path)
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| rel_path.to_string());
        if fname.len() > 8 {
            return fname[..fname.len() - 8].to_string();
        }
    }
    let p = Path::new(rel_path);
    p.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel_path.to_string())
}

pub fn note_rel_no_ext(rel_path: &str) -> String {
    if let Some(stripped) = rel_path.strip_suffix(".md") {
        stripped.to_string()
    } else if let Some(stripped) = rel_path.strip_suffix(".MD") {
        stripped.to_string()
    } else {
        rel_path.to_string()
    }
}

fn build_tree_dir(vault_root: &Path, dir: &Path) -> Result<Vec<FileNode>, String> {
    let mut entries_list = Vec::new();
    let rd = fs::read_dir(dir).map_err(|e| format!("Failed to read dir {dir:?}: {e}"))?;
    for entry in rd {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let rel = path
            .strip_prefix(vault_root)
            .map(normalize_rel_path)
            .unwrap_or_else(|_| name.clone());
        if is_ignored_system_rel(&rel) {
            continue;
        }
        let meta = fs::metadata(&path).map_err(|e| format!("Metadata error for {path:?}: {e}"))?;
        let is_dir = meta.is_dir();
        let modified_ms = file_modified_ms(&meta);
        if is_dir {
            let children = build_tree_dir(vault_root, &path)?;
            entries_list.push(FileNode {
                name,
                rel_path: rel,
                is_dir: true,
                is_markdown: false,
                is_conflict: false,
                size: 0,
                modified_ms,
                children: Some(children),
            });
        } else {
            entries_list.push(FileNode {
                is_markdown: is_markdown_name(&name),
                is_conflict: is_conflict_name(&name),
                name,
                rel_path: rel,
                is_dir: false,
                size: meta.len(),
                modified_ms,
                children: None,
            });
        }
    }

    entries_list.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries_list)
}

pub fn scan_vault(vault_root: &Path) -> Result<VaultIndex, String> {
    ensure_vault_structure(vault_root)?;

    let tree = build_tree_dir(vault_root, vault_root)?;
    let mut state = load_sync_state(vault_root);
    let mut state_dirty = false;
    let now = now_ms();

    let mut present_rel_paths = HashSet::new();
    let mut notes = Vec::new();
    let mut all_tags_set = BTreeSet::new();
    let mut raw_occurrences: Vec<(String, String, String, usize, String)> = Vec::new();

    for entry in WalkDir::new(vault_root)
        .into_iter()
        .filter_entry(|e| {
            e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.')
        })
    {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let rel = match path.strip_prefix(vault_root) {
            Ok(r) => normalize_rel_path(r),
            Err(_) => continue,
        };
        if rel.is_empty() || is_ignored_system_rel(&rel) {
            continue;
        }

        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified_ms = file_modified_ms(&meta);
        let size = meta.len();
        let is_md = is_markdown_name(&rel);

        let (sha256, md_text) = if is_md {
            let bytes = match fs::read(path) {
                Ok(b) => b,
                Err(_) => continue,
            };
            let sha = sha256_bytes(&bytes);
            let txt = String::from_utf8_lossy(&bytes).into_owned();
            (sha, Some(txt))
        } else {
            let sha = match sha256_file(path) {
                Ok(s) => s,
                Err(_) => continue,
            };
            (sha, None)
        };

        present_rel_paths.insert(rel.clone());

        match state.entries.get_mut(&rel) {
            Some(existing) => {
                if existing.sha256 != sha256 || existing.deleted {
                    existing.sha256 = sha256.clone();
                    existing.updated_at_ms = modified_ms.max(now);
                    existing.deleted = false;
                    state_dirty = true;
                }
            }
            None => {
                state.entries.insert(
                    rel.clone(),
                    StateEntry {
                        rel_path: rel.clone(),
                        sha256: sha256.clone(),
                        last_synced_sha256: None,
                        updated_at_ms: modified_ms,
                        deleted: false,
                    },
                );
                state_dirty = true;
            }
        }

        if let Some(content) = md_text {
            let parsed = parse_markdown_metadata(&content);
            let title = note_title_from_rel(&rel);
            let is_conflict = is_conflict_name(&rel);

            for tag in &parsed.tags {
                all_tags_set.insert(tag.clone());
            }
            for (target, line_no, ctx) in parsed.occurrences {
                raw_occurrences.push((rel.clone(), title.clone(), target, line_no, ctx));
            }

            notes.push(NoteMeta {
                rel_path: rel,
                title,
                sha256,
                modified_ms,
                size,
                links: parsed.links,
                tags: parsed.tags,
                snippet: parsed.snippet,
                is_conflict,
            });
        } else if is_pdf_name(&rel) || is_book_name(&rel) {
            let title = note_title_from_rel(&rel);
            let is_conflict = is_conflict_name(&rel);
            notes.push(NoteMeta {
                snippet: document_format_label(&rel).to_string(),
                rel_path: rel,
                title,
                sha256,
                modified_ms,
                size,
                links: Vec::new(),
                tags: Vec::new(),
                is_conflict,
            });
        }
    }

    for (rel, entry) in state.entries.iter_mut() {
        if !present_rel_paths.contains(rel) && !entry.deleted {
            entry.deleted = true;
            entry.updated_at_ms = now;
            state_dirty = true;
        }
    }

    if state_dirty {
        save_sync_state(vault_root, &state)?;
    }

    notes.sort_by_key(|a| a.rel_path.to_lowercase());

    let mut lookup: HashMap<String, String> = HashMap::new();
    for n in &notes {
        let no_ext = note_rel_no_ext(&n.rel_path).to_lowercase();
        lookup.insert(n.rel_path.to_lowercase(), n.rel_path.clone());
        lookup.insert(no_ext, n.rel_path.clone());
        lookup
            .entry(n.title.to_lowercase())
            .or_insert_with(|| n.rel_path.clone());
    }

    let mut backlinks: HashMap<String, Vec<BacklinkItem>> = HashMap::new();
    for (source_path, source_title, target, line_number, context) in raw_occurrences {
        let key_raw = target.to_lowercase();
        let key = note_rel_no_ext(&target).to_lowercase();
        let resolved_target = lookup
            .get(&key_raw)
            .or_else(|| lookup.get(&key))
            .cloned()
            .unwrap_or_else(|| {
                if is_pdf_name(&target) || is_book_name(&target) {
                    target.clone()
                } else {
                    format!("{}.md", note_rel_no_ext(&target))
                }
            });
        if resolved_target == source_path {
            continue;
        }
        backlinks
            .entry(resolved_target)
            .or_default()
            .push(BacklinkItem {
                source_path,
                source_title,
                line_number,
                context,
            });
    }

    let vault_name = vault_root
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Vault".to_string());

    Ok(VaultIndex {
        vault_path: vault_root.to_string_lossy().into_owned(),
        vault_name,
        tree,
        notes,
        backlinks,
        all_tags: all_tags_set.into_iter().collect(),
    })
}

fn fuzzy_subsequence_score(haystack: &str, needle: &str) -> Option<i64> {
    if needle.is_empty() {
        return Some(1);
    }
    let mut h_chars = haystack.chars().enumerate();
    let mut score = 0i64;
    let mut last_idx: Option<usize> = None;
    for nc in needle.chars() {
        let mut found = None;
        for (idx, hc) in &mut h_chars {
            if hc == nc {
                found = Some(idx);
                break;
            }
        }
        let idx = found?;
        if let Some(prev) = last_idx {
            if idx == prev + 1 {
                score += 12;
            } else {
                score += 4;
            }
        } else {
            score += if idx == 0 { 20 } else { 8 };
        }
        last_idx = Some(idx);
    }
    Some(score)
}

pub fn search_vault_notes(vault_root: &Path, index: &VaultIndex, query: &str) -> Vec<SearchHit> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        let mut hits: Vec<SearchHit> = index
            .notes
            .iter()
            .map(|n| SearchHit {
                rel_path: n.rel_path.clone(),
                title: n.title.clone(),
                score: n.modified_ms as i64,
                matched_line: if n.snippet.is_empty() {
                    None
                } else {
                    Some(n.snippet.clone())
                },
                line_number: None,
            })
            .collect();
        hits.sort_by_key(|a| std::cmp::Reverse(a.score));
        return hits;
    }

    let mut hits = Vec::new();
    for note in &index.notes {
        let title_lower = note.title.to_lowercase();
        let path_lower = note.rel_path.to_lowercase();

        let mut score = 0i64;
        if title_lower == q {
            score += 1000;
        } else if title_lower.starts_with(&q) {
            score += 600;
        } else if title_lower.contains(&q) {
            score += 400;
        } else if path_lower.contains(&q) {
            score += 250;
        } else if let Some(fuzzy) = fuzzy_subsequence_score(&title_lower, &q) {
            score += 100 + fuzzy;
        }

        let mut matched_line = None;
        let mut matched_line_num = None;

        if is_markdown_name(&note.rel_path) {
            if let Ok(abs) = crate::vault::resolve_vault_path(vault_root, &note.rel_path) {
                if let Ok(text) = fs::read_to_string(abs) {
                    for (idx, line) in text.lines().enumerate() {
                        if line.to_lowercase().contains(&q) {
                            score += 120;
                            matched_line = Some(line.trim().chars().take(160).collect());
                            matched_line_num = Some(idx + 1);
                            break;
                        }
                    }
                }
            }
        }

        if score > 0 {
            hits.push(SearchHit {
                rel_path: note.rel_path.clone(),
                title: note.title.clone(),
                score,
                matched_line,
                line_number: matched_line_num,
            });
        }
    }

    hits.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });
    hits
}
