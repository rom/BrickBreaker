//go:build linux && amd64

package harden

import "golang.org/x/sys/unix"

const (
	auditArch = unix.AUDIT_ARCH_X86_64
	x32Bit    = 0x40000000 // __X32_SYSCALL_BIT: the x32 ABI is rejected
)

// allowArch are legacy system calls that only exist on amd64 and that the
// Go runtime or standard library may still use.
var allowArch = []uintptr{
	unix.SYS_OPEN, unix.SYS_STAT, unix.SYS_LSTAT, unix.SYS_ACCESS, unix.SYS_READLINK,
	unix.SYS_POLL, unix.SYS_SELECT, unix.SYS_EPOLL_WAIT, unix.SYS_PIPE, unix.SYS_DUP2,
	unix.SYS_ACCEPT, unix.SYS_GETRLIMIT, unix.SYS_ARCH_PRCTL, unix.SYS_TIME,
	unix.SYS_GETDENTS, unix.SYS_RENAME, unix.SYS_UNLINK, unix.SYS_MKDIR,
}
