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

from backend.utils.windows_job import attach_kill_job

_CREATE_SUSPENDED = 0x00000004
_THREAD_SUSPEND_RESUME = 0x0002


def _attach_job(proc: subprocess.Popen[bytes]) -> Callable[[], None]:
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenThread.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenThread.restype = wintypes.HANDLE
    kernel.ResumeThread.argtypes = [wintypes.HANDLE]
    kernel.ResumeThread.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]

    terminate = attach_kill_job(proc.pid)
    try:
        # @external(Win32) CREATE_SUSPENDED impide que el proceso lance hijos antes de quedar asociado al job.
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
        terminate()
        raise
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
