//go:build linux && (amd64 || arm64)

package harden

import (
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/unix"
)

// Classic BPF opcodes.
const (
	bpfLdWAbs  = 0x20 // BPF_LD | BPF_W | BPF_ABS
	bpfJeqK    = 0x15 // BPF_JMP | BPF_JEQ | BPF_K
	bpfJgeK    = 0x35 // BPF_JMP | BPF_JGE | BPF_K
	bpfJsetK   = 0x45 // BPF_JMP | BPF_JSET | BPF_K
	bpfRetK    = 0x06 // BPF_RET | BPF_K
	offNr      = 0    // offsetof(struct seccomp_data, nr)
	offArch    = 4    // offsetof(struct seccomp_data, arch)
	offArgs    = 16   // offsetof(struct seccomp_data, args); 8 bytes each, little endian
	maxProgLen = 4096 // BPF_MAXINSNS
)

// allowCommon are the system calls (available on every supported
// architecture) that the server needs once it is running: the Go runtime
// (threads, signals, memory, timers, netpoll), net/http serving on already
// open listeners, crypto/tls, reading the static files and certificates,
// and the atomic rewrite of the score file. Notably absent: socket,
// connect, bind, listen (no new sockets), execve/execveat, ptrace, mount,
// namespaces, bpf, keyrings, io_uring, module loading, chown, set*id.
var allowCommon = []uintptr{
	// file descriptors and I/O
	unix.SYS_READ, unix.SYS_WRITE, unix.SYS_READV, unix.SYS_WRITEV,
	unix.SYS_PREAD64, unix.SYS_PWRITE64, unix.SYS_CLOSE, unix.SYS_LSEEK,
	unix.SYS_FCNTL, unix.SYS_DUP, unix.SYS_DUP3, unix.SYS_PIPE2,
	unix.SYS_SENDFILE, unix.SYS_SPLICE,
	// files (Landlock decides which paths)
	unix.SYS_OPENAT, unix.SYS_OPENAT2, unix.SYS_FSTAT, unix.SYS_NEWFSTATAT, unix.SYS_STATX,
	unix.SYS_FSTATFS, unix.SYS_STATFS, unix.SYS_GETDENTS64, unix.SYS_READLINKAT,
	unix.SYS_FACCESSAT, unix.SYS_FACCESSAT2, unix.SYS_GETCWD,
	unix.SYS_MKDIRAT, unix.SYS_UNLINKAT, unix.SYS_RENAMEAT, unix.SYS_RENAMEAT2,
	unix.SYS_FSYNC, unix.SYS_FDATASYNC, unix.SYS_FTRUNCATE, unix.SYS_FCHMOD,
	// memory
	unix.SYS_MMAP, unix.SYS_MUNMAP, unix.SYS_MPROTECT, unix.SYS_MADVISE, unix.SYS_MINCORE, unix.SYS_BRK,
	// signals
	unix.SYS_RT_SIGACTION, unix.SYS_RT_SIGPROCMASK, unix.SYS_RT_SIGRETURN, unix.SYS_SIGALTSTACK,
	// threads, scheduling, time
	unix.SYS_FUTEX, unix.SYS_SCHED_YIELD, unix.SYS_SCHED_GETAFFINITY, unix.SYS_NANOSLEEP,
	unix.SYS_CLOCK_NANOSLEEP, unix.SYS_CLOCK_GETTIME, unix.SYS_CLOCK_GETRES, unix.SYS_GETTIMEOFDAY,
	unix.SYS_SETITIMER, unix.SYS_TIMER_CREATE, unix.SYS_TIMER_SETTIME, unix.SYS_TIMER_DELETE,
	unix.SYS_GETPID, unix.SYS_GETTID, unix.SYS_GETPPID, unix.SYS_RESTART_SYSCALL,
	unix.SYS_EXIT, unix.SYS_EXIT_GROUP, unix.SYS_GETRANDOM, unix.SYS_UNAME,
	unix.SYS_GETUID, unix.SYS_GETEUID, unix.SYS_GETGID, unix.SYS_GETEGID,
	unix.SYS_GETRESUID, unix.SYS_GETRESGID, unix.SYS_GETGROUPS,
	// netpoll
	unix.SYS_EPOLL_CREATE1, unix.SYS_EPOLL_CTL, unix.SYS_EPOLL_PWAIT, unix.SYS_EPOLL_PWAIT2,
	unix.SYS_EVENTFD2, unix.SYS_PPOLL, unix.SYS_PSELECT6,
	// sockets that are already open (accepted connections, listeners)
	unix.SYS_ACCEPT4, unix.SYS_GETSOCKNAME, unix.SYS_GETPEERNAME, unix.SYS_SETSOCKOPT,
	unix.SYS_GETSOCKOPT, unix.SYS_RECVFROM, unix.SYS_SENDTO, unix.SYS_RECVMSG,
	unix.SYS_SENDMSG, unix.SYS_SHUTDOWN,
}

// argRule allows a system call only when one argument has a given value.
type argRule struct {
	nr  uintptr
	arg int // argument index 0-5
	// eq: the full 64-bit argument must equal val.
	// set: the low 32 bits must have all bits of val set.
	eq, set bool
	val     uint64
}

// argRules restrict otherwise dangerous calls to the forms Go uses.
func argRules(pid int) []argRule {
	return []argRule{
		// clone only for new threads (Go never forks without exec, and
		// execve is not allowed anyway).
		{nr: unix.SYS_CLONE, arg: 0, set: true, val: unix.CLONE_THREAD},
		// signals only to our own process (runtime preemption uses
		// tgkill(getpid(), tid, SIGURG); a fatal signal is re-raised
		// with kill(getpid(), sig)).
		{nr: unix.SYS_TGKILL, arg: 0, eq: true, val: uint64(pid)},
		{nr: unix.SYS_KILL, arg: 0, eq: true, val: uint64(pid)},
		// prlimit64 only to read limits (new_limit == NULL).
		{nr: unix.SYS_PRLIMIT64, arg: 2, eq: true, val: 0},
	}
}

// AllowedSyscalls returns the system call numbers the filter allows
// unconditionally on this architecture.
func AllowedSyscalls() []uintptr {
	return append(append([]uintptr{}, allowCommon...), allowArch...)
}

func retAction(action string) (uint32, error) {
	switch action {
	case ActionErrno, "":
		return unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM), nil
	case ActionKill:
		return unix.SECCOMP_RET_KILL_PROCESS, nil
	case ActionTrap:
		return unix.SECCOMP_RET_TRAP, nil
	case ActionLog:
		return unix.SECCOMP_RET_LOG, nil
	}
	return 0, fmt.Errorf("unknown seccomp action %q", action)
}

// BuildFilter returns the BPF program for the given default action and the
// process id used by the kill/tgkill rules.
func BuildFilter(action string, pid int) ([]unix.SockFilter, error) {
	def, err := retAction(action)
	if err != nil {
		return nil, err
	}
	allow := unix.SockFilter{Code: bpfRetK, K: unix.SECCOMP_RET_ALLOW}
	ret := func(k uint32) unix.SockFilter { return unix.SockFilter{Code: bpfRetK, K: k} }
	ld := func(off uint32) unix.SockFilter { return unix.SockFilter{Code: bpfLdWAbs, K: off} }
	jeq := func(k uint32, jt, jf uint8) unix.SockFilter {
		return unix.SockFilter{Code: bpfJeqK, K: k, Jt: jt, Jf: jf}
	}

	f := []unix.SockFilter{
		ld(offArch),
		jeq(auditArch, 1, 0),
		ret(unix.SECCOMP_RET_KILL_PROCESS), // foreign architecture: never legitimate
		ld(offNr),
	}
	if x32Bit != 0 {
		f = append(f, unix.SockFilter{Code: bpfJgeK, K: x32Bit, Jt: 0, Jf: 1}, ret(unix.SECCOMP_RET_ERRNO|uint32(unix.EPERM)))
	}
	// clone3 cannot be filtered by flags (they are behind a pointer); make
	// it fail with ENOSYS so that callers fall back to clone.
	f = append(f, jeq(uint32(unix.SYS_CLONE3), 0, 1), ret(unix.SECCOMP_RET_ERRNO|uint32(unix.ENOSYS)))

	for _, nr := range AllowedSyscalls() {
		f = append(f, jeq(uint32(nr), 0, 1), allow)
	}
	for _, r := range argRules(pid) {
		lo := uint32(offArgs + 8*r.arg)
		var inner []unix.SockFilter
		switch {
		case r.set:
			inner = []unix.SockFilter{
				ld(lo),
				{Code: bpfJsetK, K: uint32(r.val), Jt: 0, Jf: 1},
				allow,
				ret(def),
			}
		case r.eq:
			inner = []unix.SockFilter{
				ld(lo),
				jeq(uint32(r.val), 0, 3),
				ld(lo + 4),
				jeq(uint32(r.val>>32), 0, 1),
				allow,
				ret(def),
			}
		}
		f = append(f, jeq(uint32(r.nr), 0, uint8(len(inner))))
		f = append(f, inner...)
	}
	f = append(f, ret(def))
	if len(f) > maxProgLen {
		return nil, fmt.Errorf("seccomp filter too long (%d instructions)", len(f))
	}
	return f, nil
}

func applySeccomp(action string) (int, error) {
	f, err := BuildFilter(action, os.Getpid())
	if err != nil {
		return 0, err
	}
	def, _ := retAction(action)
	def &= unix.SECCOMP_RET_ACTION_FULL // the query takes the bare action
	// SECCOMP_RET_LOG and KILL_PROCESS need newer kernels; ask first
	// (kernels before 4.14 answer EINVAL and the load below decides).
	if _, _, e := unix.Syscall(unix.SYS_SECCOMP, unix.SECCOMP_GET_ACTION_AVAIL, 0, uintptr(unsafe.Pointer(&def))); e == unix.EOPNOTSUPP {
		return 0, fmt.Errorf("seccomp action %q not supported by this kernel", action)
	}
	prog := unix.SockFprog{Len: uint16(len(f)), Filter: &f[0]}
	r, _, e := unix.Syscall(unix.SYS_SECCOMP, unix.SECCOMP_SET_MODE_FILTER, unix.SECCOMP_FILTER_FLAG_TSYNC, uintptr(unsafe.Pointer(&prog)))
	if e != 0 {
		return 0, fmt.Errorf("seccomp: %w", e)
	}
	if r != 0 {
		return 0, fmt.Errorf("seccomp: thread %d could not be synchronised", r)
	}
	return len(AllowedSyscalls()) + len(argRules(0)), nil
}
