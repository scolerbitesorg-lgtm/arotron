#!/usr/bin/env python3
"""Run a command with the kernel's own filesystem rules around it.

The hub's shell and code tools used to run as the same uid as the hub itself, so a command could read
the keys or delete the checkout. On 11 Dec `rm -rf /home/container/app` did exactly that. There is no
root here and no user namespaces, so this uses Landlock (Linux 5.13+): the process restricts itself
before it execs, and the kernel enforces it for the process and every child.

Usage: sandbox_exec.py <sandbox-dir> <cmd> [args...]
Exit: the command's own exit code, or 111 when Landlock is unavailable (nothing is run).
"""
import ctypes
import os
import resource
import sys

SYS_CREATE = 444
SYS_ADD_RULE = 445
SYS_RESTRICT = 446
VERSION_FLAG = 1
RULE_PATH_BENEATH = 1
PR_SET_NO_NEW_PRIVS = 38

EXECUTE = 1 << 0
WRITE_FILE = 1 << 1
READ_FILE = 1 << 2
READ_DIR = 1 << 3
REMOVE_DIR = 1 << 4
REMOVE_FILE = 1 << 5
MAKE_CHAR = 1 << 6
MAKE_DIR = 1 << 7
MAKE_REG = 1 << 8
MAKE_SOCK = 1 << 9
MAKE_FIFO = 1 << 10
MAKE_BLOCK = 1 << 11
MAKE_SYM = 1 << 12
REFER = 1 << 13          # ABI 2
TRUNCATE = 1 << 14       # ABI 3
IOCTL_DEV = 1 << 15      # ABI 5

READ_ONLY = EXECUTE | READ_FILE | READ_DIR
# REFER and TRUNCATE have to be granted too, not only handled: with them handled but not allowed, a
# command could create a new file inside the sandbox but not overwrite an existing one ('echo x > f'
# on a file that already existed came back Permission denied), which is a working directory that
# does not work. add_path masks these against the kernel's ABI, so an older kernel ignores them.
FULL = (READ_ONLY | WRITE_FILE | REMOVE_DIR | REMOVE_FILE | MAKE_CHAR | MAKE_DIR | MAKE_REG
        | MAKE_SOCK | MAKE_FIFO | MAKE_BLOCK | MAKE_SYM | REFER | TRUNCATE | IOCTL_DEV)

# Programs and libraries the command needs to run at all, readable but never writable.
RO = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/etc', '/opt', '/proc', '/sys']
# Somewhere for scratch files that is not the hub's own state. /tmp is deliberately not here: the hub
# and other agents keep working files there, so the sandbox gets its own tmp dir instead (TMPDIR below).
RW = ['/dev/shm']

libc = ctypes.CDLL('libc.so.6', use_errno=True)
libc.syscall.restype = ctypes.c_long
libc.prctl.restype = ctypes.c_int


class RulesetAttr(ctypes.Structure):
    _fields_ = [('handled_access_fs', ctypes.c_uint64), ('handled_access_net', ctypes.c_uint64), ('scoped', ctypes.c_uint64)]


class PathBeneath(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]


def abi_version():
    v = libc.syscall(SYS_CREATE, None, ctypes.c_size_t(0), ctypes.c_uint(VERSION_FLAG))
    return int(v)


def handled_mask(abi):
    mask = (1 << 13) - 1            # ABI 1 bits: execute .. make_sym
    if abi >= 2:
        mask |= REFER
    if abi >= 3:
        mask |= TRUNCATE
    if abi >= 5:
        mask |= IOCTL_DEV
    return mask


def add_path(ruleset_fd, path, access):
    try:
        fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
    except OSError:
        return False
    try:
        rule = PathBeneath(allowed_access=access & handled_mask(abi_version()), parent_fd=fd)
        r = libc.syscall(SYS_ADD_RULE, ctypes.c_int(ruleset_fd), ctypes.c_int(RULE_PATH_BENEATH), ctypes.byref(rule), ctypes.c_uint(0))
        return r == 0
    finally:
        os.close(fd)


def main(argv):
    if len(argv) < 3:
        sys.stderr.write('usage: sandbox_exec.py <sandbox-dir> <cmd> [args...]\n')
        return 2
    sandbox = os.path.abspath(argv[1])
    cmd = argv[2:]
    if not os.path.isdir(sandbox):
        sys.stderr.write('sandbox_exec: no such sandbox dir: ' + sandbox + '\n')
        return 2
    abi = abi_version()
    if abi < 1:
        sys.stderr.write('sandbox_exec: Landlock is not available on this kernel, refusing to run unconfined\n')
        return 111
    mask = handled_mask(abi)
    attr = RulesetAttr(handled_access_fs=mask, handled_access_net=0, scoped=0)
    fd = libc.syscall(SYS_CREATE, ctypes.byref(attr), ctypes.c_size_t(ctypes.sizeof(attr)), ctypes.c_uint(0))
    if fd < 0:
        sys.stderr.write('sandbox_exec: landlock_create_ruleset failed (errno %d)\n' % ctypes.get_errno())
        return 111
    for p in RO:
        add_path(fd, p, READ_ONLY)
    for p in RW:
        add_path(fd, p, FULL)
    add_path(fd, sandbox, FULL)
    # Resource limits: a runaway script is killed here instead of taking the hub down with it. They are
    # soft limits on the sandboxed process and its children only, and every one can be raised or lowered
    # with an env var for a task that needs more.
    def envint(name, default):
        try:
            return int(os.environ.get(name, default))
        except (TypeError, ValueError):
            return default
    limits = [
        (resource.RLIMIT_AS, envint('HUB_SANDBOX_MEM_MB', 2048) * 1024 * 1024),
        (resource.RLIMIT_CPU, envint('HUB_SANDBOX_CPU_S', 300)),
        (resource.RLIMIT_FSIZE, envint('HUB_SANDBOX_FILE_MB', 256) * 1024 * 1024),
        (resource.RLIMIT_NOFILE, envint('HUB_SANDBOX_FDS', 1024)),
    ]
    for what, value in limits:
        try:
            resource.setrlimit(what, (value, value))
        except (ValueError, OSError) as e:
            sys.stderr.write('sandbox_exec: could not set limit %s: %s\n' % (what, e))
            return 111
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        sys.stderr.write('sandbox_exec: prctl(NO_NEW_PRIVS) failed\n')
        return 111
    if libc.syscall(SYS_RESTRICT, ctypes.c_int(fd), ctypes.c_uint(0)) != 0:
        sys.stderr.write('sandbox_exec: landlock_restrict_self failed (errno %d)\n' % ctypes.get_errno())
        return 111
    os.close(fd)
    os.chdir(sandbox)
    os.environ['HOME'] = sandbox
    tmp = os.path.join(sandbox, 'tmp')
    try:
        os.makedirs(tmp, exist_ok=True)
    except OSError:
        pass
    os.environ['TMPDIR'] = tmp
    os.environ['TMP'] = tmp
    os.environ['TEMP'] = tmp
    try:
        os.execvp(cmd[0], cmd)
    except OSError as e:
        sys.stderr.write('sandbox_exec: ' + str(e) + '\n')
        return 127


if __name__ == '__main__':
    sys.exit(main(sys.argv))
