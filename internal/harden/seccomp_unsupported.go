//go:build linux && !amd64 && !arm64

package harden

import "errors"

func applySeccomp(string) (int, error) {
	return 0, errors.New("the seccomp allow list is only defined for amd64 and arm64")
}
