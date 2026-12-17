from __future__ import annotations

import contextlib
import ctypes
import os
import signal
import subprocess
import sys
from collections.abc import Callable
from ctypes import wintypes

import psutil

_CREATE_SUSPENDED = 0x00000004
_KILL_ON_JOB_CLOSE = 0x00002000
_EXTENDED_LIMIT_INFORMATION = 9
_PROCESS_SET_QUOTA_AND_TERMINATE = 0x0101
_THREAD_SUSPEND_RESUME = 0x0002


class _BasicLimits(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_longlong),
        ("PerJobUserTimeLimit", ctypes.c_longlong),
        ("LimitFlags", wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wintypes.DWORD),
        ("SchedulingClass", wintypes.DWORD),
    ]


class _ExtendedLimits(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _BasicLimits),
        ("IoInfo", ctypes.c_ulonglong * 6),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


def _attach_job(proc: subprocess.Popen[bytes]) -> Callable[[], None]:
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.OpenThread.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenThread.restype = wintypes.HANDLE
    kernel.ResumeThread.argtypes = [wintypes.HANDLE]
    kernel.ResumeThread.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]

    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError()
    try:
        limits = _ExtendedLimits()
        limits.BasicLimitInformation.LimitFlags = _KILL_ON_JOB_CLOSE
        if not kernel.SetInformationJobObject(job, _EXTENDED_LIMIT_INFORMATION, ctypes.byref(limits), ctypes.sizeof(limits)):
            raise ctypes.WinError()
        process = kernel.OpenProcess(_PROCESS_SET_QUOTA_AND_TERMINATE, False, proc.pid)
        if not process:
            raise ctypes.WinError()
        try:
            if not kernel.AssignProcessToJobObject(job, process):
                raise ctypes.WinError()
        finally:
            kernel.CloseHandle(process)
        # @external(Win32) CREATE_SUSPENDED deja un solo hilo hasta que lo reanudamos, ya dentro del job.
        (initial_thread,) = psutil.Process(proc.pid).threads()
        thread = kernel.OpenThread(_THREAD_SUSPEND_RESUME, False, initial_thread.id)
        if not thread:
            raise ctypes.WinError()
        try:
            if kernel.ResumeThread(thread) == 0xFFFFFFFF:
                raise ctypes.WinError()
        finally:
            kernel.CloseHandle(thread)
    except BaseException:
        kernel.CloseHandle(job)
        raise

    def terminate() -> None:
        kernel.CloseHandle(job)

    return terminate


def spawn_stdio(
    executable_path: str, args: list[str], env: dict[str, str],
) -> tuple[subprocess.Popen[bytes], Callable[[], None]]:
    windows = sys.platform == "win32"
    batch = windows and os.path.splitext(executable_path)[1].lower() in {".cmd", ".bat"}
    proc = subprocess.Popen(
        [executable_path, *args],
        executable=None if batch else executable_path,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env,
        text=False, encoding=None, creationflags=_CREATE_SUSPENDED if windows else 0,
        start_new_session=not windows,
    )
    if sys.platform == "win32":
        try:
            return proc, _attach_job(proc)
        except BaseException:
            proc.kill()
            proc.wait()
            if proc.stdin is not None:
                proc.stdin.close()
            if proc.stdout is not None:
                proc.stdout.close()
            raise

    def terminate() -> None:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)

    return proc, terminate
