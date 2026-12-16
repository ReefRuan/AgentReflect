"""Local file locks and Windows owner-only storage for the dashboard."""
from contextlib import contextmanager
import errno
import os


@contextmanager
def exclusive(path, *, blocking=True):
    with path.open("a+b") as stream:
        if os.name == "nt":
            import msvcrt

            stream.seek(0)
            try:
                msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK, 1)
            except OSError as exc:
                if exc.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                    raise BlockingIOError(errno.EAGAIN, "file locked") from exc
                raise
        else:
            import fcntl

            fcntl.flock(stream, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        # Both OS locks are released by closing this handle, including on exceptions.
        yield


def is_link(path):
    if os.name != "nt":
        return path.is_symlink()
    try:
        return bool(path.lstat().st_file_attributes & 0x400)  # FILE_ATTRIBUTE_REPARSE_POINT
    except FileNotFoundError:
        return False


def windows_private(folder, *, file_fd=None):
    """Create with a protected DACL, then verify owner and exact inheritable ACL."""
    import ctypes as c
    from ctypes import wintypes as w

    adv = c.WinDLL("advapi32", use_last_error=True)
    kernel = c.WinDLL("kernel32", use_last_error=True)
    ptr = c.c_void_p
    ref = c.byref

    class Attributes(c.Structure):
        _fields_ = [("size", w.DWORD), ("descriptor", ptr), ("inherit", w.BOOL)]

    def check(ok):
        if not ok:
            raise c.WinError(c.get_last_error())

    def string_descriptor(sd):
        text = w.LPWSTR()
        # OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
        check(adv.ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, 1, 5, ref(text), None))
        try:
            return text.value
        finally:
            kernel.LocalFree(text)

    folder = folder.absolute()
    for part in (*reversed(folder.parents), folder):
        if is_link(part):
            raise PermissionError("reparse point in private path")
    folder.parent.mkdir(parents=True, exist_ok=True)
    token = w.HANDLE()
    check(adv.OpenProcessToken(w.HANDLE(-1), 8, ref(token)))  # TOKEN_QUERY
    try:
        size = w.DWORD()
        adv.GetTokenInformation(token, 1, None, 0, ref(size))
        user = c.create_string_buffer(size.value)
        check(adv.GetTokenInformation(token, 1, user, size, ref(size)))
        sid = w.LPWSTR()
        check(adv.ConvertSidToStringSidW(ptr.from_buffer(user), ref(sid)))
        try:
            owner = sid.value
        finally:
            kernel.LocalFree(sid)
    finally:
        kernel.CloseHandle(token)

    descriptor = ptr()
    sddl = f"O:{owner}D:P(A;OICI;FA;;;{owner})"
    check(adv.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, ref(descriptor), None))
    try:
        attrs = Attributes(c.sizeof(Attributes), descriptor, False)
        if not kernel.CreateDirectoryW(str(folder), ref(attrs)):
            if c.get_last_error() != 183:  # ERROR_ALREADY_EXISTS
                raise c.WinError(c.get_last_error())
        if not folder.is_dir() or is_link(folder):
            raise PermissionError("unsafe storage directory")
        actual = ptr()
        status = adv.GetNamedSecurityInfoW(str(folder), 1, 5, None, None, None, None, ref(actual))
        if status:
            raise c.WinError(status)
        try:
            expected = string_descriptor(descriptor)
            if string_descriptor(actual) != expected:
                raise PermissionError("private storage owner or ACL mismatch")
            if file_fd is not None:
                import msvcrt
                handle = w.HANDLE(msvcrt.get_osfhandle(file_fd))
                security = ptr()
                status = adv.GetSecurityInfo(handle, 1, 5, None, None, None, None, ref(security))
                if status:
                    raise c.WinError(status)
                try:
                    # Elevated processes can create files owned by Administrators.
                    # In both cases the sole inherited ACE must grant just this user.
                    user = expected.split("D:", 1)[0][2:]
                    allowed = {f"O:{who}D:{flags}(A;ID;FA;;;{user})"
                               for who in (user, "BA") for flags in ("", "AI")}
                    if string_descriptor(security) not in allowed:
                        raise PermissionError("unexpected private file permissions")
                finally:
                    kernel.LocalFree(security)
        finally:
            kernel.LocalFree(actual)
    finally:
        kernel.LocalFree(descriptor)
    return folder


def native_program(crate, name):
    from pathlib import Path
    base = Path(__file__).absolute().parent
    if os.name == "nt":
        name += ".exe"
        if base.name == "server" and base.parent.name == "app":
            return base.parent / "bin" / name
    return base / "backend" / crate / "target" / "release" / name


def native_env():
    return {"SystemRoot": os.environ["SystemRoot"]} if os.name == "nt" else {}


def check_private_file(path, fd):
    import stat
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("expected single regular file")
    if os.name == "nt":
        if is_link(path) or not os.path.samestat(path.stat(), info):
            raise ValueError("unsafe file")
        try:
            windows_private(path.parent, file_fd=fd)
        except PermissionError as exc:
            raise ValueError("private storage required") from exc
    elif info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("private file required")


def client_path(value):
    """Compare Win32 drive paths with and without a verbatim prefix, without disk I/O."""
    from pathlib import Path
    import re
    text = os.fspath(value)
    if os.name == "nt" and re.match(r"^\\\\\?\\[A-Za-z]:\\", text):
        text = text[4:]
    return Path(text)
