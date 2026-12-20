//go:build !linux

package harden

// Apply is a no-op outside Linux.
func Apply(opts Options) (Report, error) {
	if opts.Log != nil && (opts.Landlock || opts.Seccomp || opts.NoNewPrivs) {
		opts.Log.Info("hardening: Landlock, seccomp and no_new_privs are Linux features; not applied on this operating system")
	}
	return Report{}, nil
}

// LandlockABI always returns 0 outside Linux.
func LandlockABI() int { return 0 }
