#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use percent_encoding::percent_decode_str;
use std::{io::Write, path::{Path, PathBuf}};
use std::borrow::Cow;
use tauri::{ipc::{InvokeBody, Request}, AppHandle, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

// A native picker chooses the destination; no arbitrary path is accepted from JS.
// The command runs off the UI thread because the picker is blocking.
#[tauri::command(async)]
fn save_document(app: AppHandle, request: Request<'_>) -> Result<&'static str, String> {
    let bytes = save_bytes(request.body())?;
    let encoded = request.headers().get("x-file-name")
        .and_then(|value| value.to_str().ok()).ok_or("Missing file name")?;
    let name = percent_decode_str(encoded).decode_utf8().map_err(|_| "Invalid file name")?;
    if name.is_empty() || name.len() > 512 || name == "." || name == ".." ||
        name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err("Invalid file name".into());
    }
    let extension = Path::new(name.as_ref()).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mut dialog = app.dialog().file().set_title("Save file").set_file_name(name.as_ref());
    if extension == "json" { dialog = dialog.add_filter("JSON backup", &["json"]); }
    if extension == "zip" { dialog = dialog.add_filter("ZIP archive", &["zip"]); }
    let Some(selected) = dialog.blocking_save_file() else { return Ok("cancelled"); };
    let selected_path = selected.into_path().map_err(|e| e.to_string())?;
    let destination = with_export_extension(&selected_path, &extension);
    // If we appended a suffix, the dialog did not confirm overwriting that path.
    write_selected_file_mode(&destination, &bytes, destination == selected_path)?;
    Ok("completed")
}

const SAVE_LIMIT: usize = 512 * 1024 * 1024;

// Tauri's custom protocol carries raw bytes. Its postMessage fallback carries
// the same bytes as a JSON array. Accept both, without silently truncating.
fn save_bytes(body: &InvokeBody) -> Result<Cow<'_, [u8]>, String> {
    match body {
        InvokeBody::Raw(bytes) if bytes.len() <= SAVE_LIMIT => Ok(Cow::Borrowed(bytes)),
        InvokeBody::Raw(_) => Err("File exceeds the save limit".into()),
        InvokeBody::Json(value) => {
            let array = value.as_array().ok_or("Expected a byte array")?;
            if array.len() > SAVE_LIMIT {
                return Err("File exceeds the save limit".into());
            }
            let mut bytes = Vec::new();
            bytes.try_reserve_exact(array.len()).map_err(|_| "Not enough memory to save file")?;
            for value in array {
                let byte = value.as_u64().filter(|n| *n <= 255).ok_or("Invalid byte in save request")?;
                bytes.push(byte as u8);
            }
            Ok(Cow::Owned(bytes))
        }
    }
}

fn with_export_extension(path: &Path, extension: &str) -> PathBuf {
    if !matches!(extension, "json" | "zip") || path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(extension)) {
        return path.to_path_buf();
    }
    let mut name = path.as_os_str().to_os_string();
    name.push(format!(".{extension}"));
    PathBuf::from(name)
}

#[cfg(test)]
fn write_selected_file(destination: &Path, bytes: &[u8]) -> Result<(), String> {
    write_selected_file_mode(destination, bytes, true)
}

fn write_selected_file_mode(destination: &Path, bytes: &[u8], overwrite: bool) -> Result<(), String> {
    let parent = destination.parent().ok_or("Invalid destination")?;
    // Preserve any existing destination until every byte has been written and synced.
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("Create temporary file: {e}"))?;
    temp.write_all(bytes).map_err(|e| format!("Write file: {e}"))?;
    temp.as_file().sync_all().map_err(|e| format!("Sync file: {e}"))?;
    // Release the temporary file handle before renaming (Windows sharing rules).
    let path = temp.into_temp_path();
    let result = if overwrite { path.persist(destination) } else { path.persist_noclobber(destination) };
    result.map_err(|e| format!("Move file to selected destination: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn export_extensions_are_preserved_or_appended() {
        assert_eq!(with_export_extension(Path::new("backup"), "json"), PathBuf::from("backup.json"));
        assert_eq!(with_export_extension(Path::new("backup.JSON"), "json"), PathBuf::from("backup.JSON"));
        assert_eq!(with_export_extension(Path::new("backup.txt"), "json"), PathBuf::from("backup.txt.json"));
        assert_eq!(with_export_extension(Path::new("package"), "zip"), PathBuf::from("package.zip"));
        assert_eq!(with_export_extension(Path::new("document"), "pdf"), PathBuf::from("document"));
    }
    #[test]
    fn adjusted_path_never_overwrites_without_confirmation() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("backup.json");
        write_selected_file(&file, b"first").unwrap();
        assert!(write_selected_file_mode(&file, b"second", false).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"first");
    }
    #[test]
    fn raw_and_fallback_bytes_match() {
        let raw = InvokeBody::Raw(vec![0, 128, 255]);
        let json = InvokeBody::Json(serde_json::json!([0, 128, 255]));
        assert_eq!(save_bytes(&raw).unwrap().as_ref(), &[0, 128, 255]);
        assert_eq!(save_bytes(&json).unwrap().as_ref(), &[0, 128, 255]);
    }
    #[test]
    fn invalid_bytes_are_rejected() {
        for value in [serde_json::json!([256]), serde_json::json!([-1]), serde_json::json!([1.5]), serde_json::json!({})] {
            assert!(save_bytes(&InvokeBody::Json(value)).is_err());
        }
    }
    #[test]
    fn creates_and_replaces_selected_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Öğrenci.json");
        write_selected_file(&file, b"first").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"first");
        write_selected_file(&file, b"second").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"second");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn missing_directory_fails_without_creating_destination() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("missing").join("backup.json");
        assert!(write_selected_file(&file, b"data").is_err());
        assert!(!file.exists());
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![save_document])
        .setup(|app| {
            let config = &app.config().app.windows[0];
            WebviewWindowBuilder::from_config(app, config)?
                .on_navigation(|url| url.scheme() == "https" && url.host_str() == Some("tauri.localhost") && url.port().is_none())
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Plicora failed to start");
}
