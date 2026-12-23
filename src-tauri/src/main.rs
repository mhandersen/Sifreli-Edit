#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Diagnostics::Debug::{
            SetErrorMode, SEM_FAILCRITICALERRORS, SEM_NOGPFAULTERRORBOX,
        };
        use windows_sys::Win32::System::LibraryLoader::{
            SetDefaultDllDirectories, SetDllDirectoryW, LOAD_LIBRARY_SEARCH_SYSTEM32,
        };
        use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

        // Harden DLL search order before any delayed system/COM/WebView2 DLLs load
        // (prevents CWD DLL hijacking when opening .sifr files from untrusted folders).
        let _ = SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
        let empty: [u16; 1] = [0];
        let _ = SetDllDirectoryW(empty.as_ptr());

        // Suppress Windows Error Reporting fault dialog / crash-dump prompts.
        SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);

        let app_id: Vec<u16> = "Zorkytech.SifreliEdit\0".encode_utf16().collect();
        let _ = SetCurrentProcessExplicitAppUserModelID(app_id.as_ptr());
    }

    sifreli_edit_lib::run()
}
