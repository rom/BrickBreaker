//go:build linux && arm64

package harden

import "golang.org/x/sys/unix"

const (
	auditArch = unix.AUDIT_ARCH_AARCH64
	x32Bit    = 0
)

// allowArch: arm64 has no legacy system calls beyond allowCommon.
var allowArch = []uintptr{}
