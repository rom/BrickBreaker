// Package harden confines the running server process on Linux.
//
// Apply is called once, after every listening socket is open and every file
// the server needs later has been located. Mechanisms, in order:
//
//  1. RLIMIT_CORE=0 and PR_SET_DUMPABLE=0 (no core dumps, no ptrace attach
//     by other processes of the same user)
//  2. PR_SET_NO_NEW_PRIVS on every thread (required by 3 and 5)
//  3. Landlock: file system access limited to the given read-only and
//     read-write paths; with ABI >= 4 TCP bind limited to the configured
//     ports and TCP connect denied; with ABI >= 6 abstract unix sockets and
//     signals scoped
//  4. all capabilities dropped (ambient, bounding set when permitted,
//     effective, permitted, inheritable) on every thread
//  5. a seccomp-bpf allow list of the system calls the Go runtime, net/http
//     and crypto/tls need, synchronised to all threads
//
// Every mechanism degrades gracefully: when the kernel (or a container
// runtime) does not offer it, a warning is logged and the rest is applied,
// unless Strict is set. On other operating systems Apply is a no-op.
//
// Go is multi-threaded before main runs and most of these attributes are
// per thread, so per-thread operations use syscall.AllThreadsSyscall, which
// requires CGO_ENABLED=0, and seccomp uses SECCOMP_FILTER_FLAG_TSYNC.
package harden

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"runtime"
)

// Seccomp actions for system calls outside the allow list.
const (
	ActionErrno = "errno" // fail with EPERM (default; the server keeps running)
	ActionKill  = "kill"  // kill the process (SECCOMP_RET_KILL_PROCESS)
	ActionTrap  = "trap"  // SIGSYS: the Go runtime prints a stack trace and exits (debugging)
	ActionLog   = "log"   // allow, but log to the kernel audit log (testing a new allow list)
)

// Options selects what to apply.
type Options struct {
	NoNewPrivs bool
	Landlock   bool
	Seccomp    bool
	DropCaps   bool
	// SeccompAction is one of the Action* constants ("" = errno).
	SeccompAction string

	// ReadOnly and ReadWrite are files or directories that remain
	// accessible under Landlock. Everything else is denied. Paths that do
	// not exist are skipped.
	ReadOnly  []string
	ReadWrite []string
	// BindPorts are the TCP ports the process may bind (Landlock ABI >= 4).
	// Already bound listeners keep working regardless.
	BindPorts []int

	// Strict turns "mechanism unavailable" warnings into errors.
	Strict bool

	Log *slog.Logger
}

// Report describes what was actually applied.
type Report struct {
	NoNewPrivs    bool
	LandlockABI   int  // 0 = not applied
	LandlockNet   bool // TCP bind/connect rules (ABI >= 4)
	CapsDropped   bool
	Seccomp       bool
	SeccompAction string
	SeccompRules  int // number of allowed system calls
}

// ErrCgo is returned when per-thread attributes cannot be applied because
// the binary was built with cgo.
var ErrCgo = errors.New("this binary was built with cgo; rebuild with CGO_ENABLED=0 to use the hardening " +
	"(or disable it with -harden=false)")

// CheckRoot refuses to run as uid 0 unless allowed.
func CheckRoot(allowRoot bool) error {
	if runtime.GOOS == "windows" || os.Geteuid() != 0 || allowRoot {
		return nil
	}
	return fmt.Errorf("refusing to run as root: run as an unprivileged user (see deploy/systemd/brickbreaker.service; " +
		"to use a port below 1024 grant CAP_NET_BIND_SERVICE, e.g. AmbientCapabilities=CAP_NET_BIND_SERVICE or " +
		"setcap cap_net_bind_service=+ep) or pass -allow-root")
}

// LogReport logs what was applied.
func LogReport(log *slog.Logger, rep Report) {
	if log == nil {
		log = slog.Default()
	}
	ll := "off"
	if rep.LandlockABI > 0 {
		ll = fmt.Sprintf("on (ABI %d, network rules %v)", rep.LandlockABI, rep.LandlockNet)
	}
	sc := "off"
	if rep.Seccomp {
		sc = fmt.Sprintf("on (allow list of %d system calls, default action %s)", rep.SeccompRules, rep.SeccompAction)
	}
	log.Info("hardening applied", "os", runtime.GOOS, "no_new_privs", rep.NoNewPrivs, "landlock", ll,
		"capabilities_dropped", rep.CapsDropped, "seccomp", sc)
}
