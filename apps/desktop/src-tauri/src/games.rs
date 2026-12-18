//! Lightweight native running-process scanner for game activity detection.
//! The game catalog and logos live on the Tiscord server; the desktop app only reports
//! lowercase executable names so the UI can match them against the server catalog.
use std::collections::HashSet;

#[cfg(target_os = "windows")]
pub fn list_running_processes() -> Vec<String> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
    };

    let mut out = HashSet::new();
    // SAFETY: Standard Win32 Toolhelp32 snapshot iteration with zeroed struct and valid dwSize.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return Vec::new();
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                if len > 0 {
                    let name =
                        String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                    out.insert(name);
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    out.into_iter().collect()
}

#[cfg(target_os = "linux")]
pub fn list_running_processes() -> Vec<String> {
    let mut out = HashSet::new();
    if let Ok(entries) = std::fs::read_dir("/proc") {
        for entry in entries.flatten() {
            let fname = entry.file_name();
            if fname.to_string_lossy().chars().all(|c| c.is_ascii_digit())
                && let Ok(comm) = std::fs::read_to_string(entry.path().join("comm"))
            {
                let name = comm.trim().to_ascii_lowercase();
                if !name.is_empty() {
                    out.insert(name);
                }
            }
        }
    }
    out.into_iter().collect()
}

#[cfg(target_os = "macos")]
pub fn list_running_processes() -> Vec<String> {
    let mut out = HashSet::new();
    if let Ok(output) = std::process::Command::new("ps")
        .args(["-A", "-o", "comm="])
        .output()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if let Some(base) = line.trim().rsplit('/').next() {
                let name = base.to_ascii_lowercase();
                if !name.is_empty() {
                    out.insert(name);
                }
            }
        }
    }
    out.into_iter().collect()
}

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
pub fn list_running_processes() -> Vec<String> {
    Vec::new()
}
