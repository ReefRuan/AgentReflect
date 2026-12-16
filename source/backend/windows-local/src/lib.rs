//! Windows-only handle identity and private NTFS storage. No process-global ACL changes.
#![cfg(windows)]
use std::{
    fs::{self, File},
    io,
    os::windows::{ffi::OsStrExt, fs::MetadataExt, io::AsRawHandle},
    path::Path,
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
    System::Threading::*,
};

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn info(file: &File) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
    // SAFETY: file remains open and the output is a fully sized POD structure.
    unsafe {
        let mut data = std::mem::zeroed();
        check(GetFileInformationByHandle(file.as_raw_handle(), &mut data))?;
        Ok(data)
    }
}
pub fn id(file: &File) -> io::Result<(u32, u32, u32)> {
    let data = info(file)?;
    Ok((
        data.dwVolumeSerialNumber,
        data.nFileIndexHigh,
        data.nFileIndexLow,
    ))
}
pub fn plain(path: &Path) -> io::Result<()> {
    if path.symlink_metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::other("reparse point in private path"));
    }
    Ok(())
}

pub fn is_socket(path: &Path) -> io::Result<bool> {
    use std::os::windows::fs::OpenOptionsExt;
    let file = File::options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
    // SAFETY: the handle is live and the output matches the requested information class.
    unsafe {
        check(GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileAttributeTagInfo,
            (&mut tag as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
            std::mem::size_of_val(&tag) as u32,
        ))?;
    }
    Ok(tag.ReparseTag == 0x80000023) // IO_REPARSE_TAG_AF_UNIX
}

struct Local(*mut std::ffi::c_void);
impl Drop for Local {
    fn drop(&mut self) {
        // SAFETY: only used for an owned LocalAlloc result, freed exactly once.
        unsafe {
            LocalFree(self.0);
        }
    }
}

fn sid() -> io::Result<String> {
    // SAFETY: TOKEN_USER is returned into an aligned buffer, which owns its SID
    // until conversion succeeds. The token is closed on all paths.
    unsafe {
        let mut token = null_mut();
        check(OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY,
            &mut token,
        ))?;
        let mut buf = [0usize; 128];
        let mut len = 0;
        let r = check(GetTokenInformation(
            token,
            TokenUser,
            buf.as_mut_ptr().cast(),
            std::mem::size_of_val(&buf) as u32,
            &mut len,
        ));
        CloseHandle(token);
        r?;
        let mut ptr = null_mut();
        check(ConvertSidToStringSidA(
            (*(buf.as_ptr().cast::<TOKEN_USER>())).User.Sid,
            &mut ptr,
        ))?;
        let _text = Local(ptr.cast());
        Ok(std::ffi::CStr::from_ptr(ptr.cast())
            .to_string_lossy()
            .into_owned())
    }
}

fn wide(path: &Path) -> io::Result<Vec<u16>> {
    let mut text: Vec<u16> = path.as_os_str().encode_wide().collect();
    if text.contains(&0) {
        return Err(io::Error::other("invalid path"));
    }
    text.push(0);
    Ok(text)
}

pub fn create_dir(path: &Path) -> io::Result<()> {
    let user = sid()?;
    let acl = format!("O:{user}D:P(A;OICI;FA;;;{user})\0");
    let name = wide(path)?;
    // SAFETY: both input strings are NUL terminated. The descriptor remains
    // alive through creation so there is no public-then-tightened interval.
    unsafe {
        let mut sd = null_mut();
        check(ConvertStringSecurityDescriptorToSecurityDescriptorA(
            acl.as_ptr(),
            1,
            &mut sd,
            null_mut(),
        ))?;
        let _descriptor = Local(sd);
        let attrs = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd,
            bInheritHandle: 0,
        };
        check(CreateDirectoryW(name.as_ptr(), &attrs))?;
    }
    require_private(path)
}

pub fn require_private(path: &Path) -> io::Result<()> {
    plain(path)?;
    let name = wide(path)?;
    let user = sid()?;
    // SAFETY: the self-relative descriptor and converted SDDL are allocated
    // by Windows. Neither is used beyond the lifetime of its Local guard.
    unsafe {
        let mut sd = null_mut();
        let fields = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
        let err = GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            fields,
            null_mut(),
            null_mut(),
            null_mut(),
            null_mut(),
            &mut sd,
        );
        if err != 0 {
            return Err(io::Error::from_raw_os_error(err as i32));
        }
        let _descriptor = Local(sd);
        let mut text = null_mut();
        check(ConvertSecurityDescriptorToStringSecurityDescriptorA(
            sd,
            1,
            fields,
            &mut text,
            null_mut(),
        ))?;
        let _text = Local(text.cast());
        let actual = std::ffi::CStr::from_ptr(text.cast()).to_string_lossy();
        // Windows may render a well-known account using a short SDDL alias.
        // Normalize both descriptors, never relax the expected ACL.
        let acl = format!("O:{user}D:P(A;OICI;FA;;;{user})\0");
        let mut expected = null_mut();
        check(ConvertStringSecurityDescriptorToSecurityDescriptorA(
            acl.as_ptr(),
            1,
            &mut expected,
            null_mut(),
        ))?;
        let _expected = Local(expected);
        let mut normalized = null_mut();
        check(ConvertSecurityDescriptorToStringSecurityDescriptorA(
            expected,
            1,
            fields,
            &mut normalized,
            null_mut(),
        ))?;
        let _normalized = Local(normalized.cast());
        if actual != std::ffi::CStr::from_ptr(normalized.cast()).to_string_lossy() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "expected current-user-only protected directory",
            ));
        }
    }
    Ok(())
}

pub fn private_dir(path: &Path) -> io::Result<()> {
    if !path.is_absolute() {
        return Err(io::Error::other("absolute directory required"));
    }
    for p in path.ancestors() {
        if p.try_exists()? {
            plain(p)?;
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    match create_dir(path) {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists && path.is_dir() => {
            require_private(path)
        }
        other => other,
    }
}
