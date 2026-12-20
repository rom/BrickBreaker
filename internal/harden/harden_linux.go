//go:build linux

package harden

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

// Apply confines the process according to opts. It is irreversible.
func Apply(opts Options) (Report, error) {
	var rep Report
	log := opts.Log
	if log == nil {
		log = slog.Default()
	}
	soft := func(what string, err error) error {
		if opts.Strict {
			return fmt.Errorf("hardening: %s: %w", what, err)
		}
		log.Warn("hardening: mechanism not applied", "mechanism", what, "err", err)
		return nil
	}

	ro := resolvePaths(opts.ReadOnly, log)
	rw := resolvePaths(opts.ReadWrite, log)

	_ = unix.Setrlimit(unix.RLIMIT_CORE, &unix.Rlimit{Cur: 0, Max: 0})
	_ = unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0) // process wide (mm attribute)

	if opts.NoNewPrivs || opts.Landlock || opts.Seccomp {
		if _, _, e := syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0, 0); e != 0 {
			if e == syscall.ENOTSUP {
				if err := soft("no_new_privs", ErrCgo); err != nil {
					return rep, err
				}
				return rep, nil // nothing per-thread can be applied
			}
			if err := soft("no_new_privs", e); err != nil {
				return rep, err
			}
		} else {
			rep.NoNewPrivs = true
		}
	}

	if opts.Landlock {
		abi, err := applyLandlock(rules{ro: ro, rw: rw, bind: opts.BindPorts}, log)
		if err != nil {
			if err := soft("landlock", err); err != nil {
				return rep, err
			}
		} else {
			rep.LandlockABI = abi
			rep.LandlockNet = abi >= 4
		}
	}

	if opts.DropCaps {
		if err := dropCapabilities(); err != nil {
			if err := soft("capabilities", err); err != nil {
				return rep, err
			}
		} else {
			rep.CapsDropped = true
		}
	}

	if opts.Seccomp {
		action := opts.SeccompAction
		if action == "" {
			action = ActionErrno
		}
		n, err := applySeccomp(action)
		if err != nil {
			if err := soft("seccomp", err); err != nil {
				return rep, err
			}
		} else {
			rep.Seccomp = true
			rep.SeccompAction = action
			rep.SeccompRules = n
		}
	}
	return rep, nil
}

// resolvePaths returns cleaned absolute paths of existing files, adding
// symlink targets so that Landlock (which checks resolved paths) also
// covers them.
func resolvePaths(in []string, log *slog.Logger) []string {
	seen := map[string]bool{}
	var out []string
	add := func(p string) {
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	for _, p := range in {
		if p == "" {
			continue
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			continue
		}
		if _, err := os.Stat(abs); err != nil {
			log.Debug("hardening: path skipped", "path", abs, "err", err)
			continue
		}
		add(abs)
		if r, err := filepath.EvalSymlinks(abs); err == nil && r != abs {
			add(r)
		}
	}
	return out
}

// dropCapabilities clears the ambient set, the bounding set (needs
// CAP_SETPCAP, skipped otherwise) and the effective, permitted and
// inheritable sets on every thread.
func dropCapabilities() error {
	_, _, _ = syscall.AllThreadsSyscall6(unix.SYS_PRCTL, unix.PR_CAP_AMBIENT, unix.PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0, 0)
	for c := 0; c <= 63; c++ {
		if r, _, e := unix.Syscall6(unix.SYS_PRCTL, unix.PR_CAPBSET_READ, uintptr(c), 0, 0, 0, 0); e != 0 || int(r) < 0 {
			break // past the last capability the kernel knows
		}
		if _, _, e := syscall.AllThreadsSyscall(unix.SYS_PRCTL, unix.PR_CAPBSET_DROP, uintptr(c), 0); e != 0 {
			break // no CAP_SETPCAP: the bounding set stays, but the sets below are emptied
		}
	}
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var cur [2]unix.CapUserData
	if err := unix.Capget(&hdr, &cur[0]); err == nil && cur == [2]unix.CapUserData{} {
		// Nothing to drop (the usual case under systemd with an empty
		// CapabilityBoundingSet, where capset itself may be filtered).
		return nil
	}
	hdr = unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var data [2]unix.CapUserData
	if _, _, e := syscall.AllThreadsSyscall(unix.SYS_CAPSET, uintptr(unsafe.Pointer(&hdr)), uintptr(unsafe.Pointer(&data[0])), 0); e != 0 {
		return fmt.Errorf("capset: %w", e)
	}
	return nil
}
