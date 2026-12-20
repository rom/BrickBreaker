//go:build linux

package harden

import (
	"bufio"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Hardening is irreversible, so it is exercised in a child process: the test
// binary re-executes itself with HARDEN_CHILD set. The child confines
// itself, checks what must fail, then serves HTTP so that the parent can
// verify that the server still works.
func TestMain(m *testing.M) {
	if mode := os.Getenv("HARDEN_CHILD"); mode != "" {
		os.Exit(child(mode))
	}
	os.Exit(m.Run())
}

const (
	exitCgo = 77
)

func child(action string) int {
	rwDir, roDir := os.Getenv("HARDEN_RW"), os.Getenv("HARDEN_RO")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 10
	}
	port := ln.Addr().(*net.TCPAddr).Port
	rep, err := Apply(Options{
		NoNewPrivs: true, Landlock: true, Seccomp: true, DropCaps: true, SeccompAction: action,
		ReadOnly: []string{roDir}, ReadWrite: []string{rwDir}, BindPorts: []int{port},
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		fmt.Println("ERR", err)
		return 11
	}
	if !rep.NoNewPrivs {
		return exitCgo
	}
	fails := []string{}
	fail := func(f string, a ...any) { fails = append(fails, fmt.Sprintf(f, a...)) }

	if rep.LandlockABI > 0 {
		if _, err := os.ReadFile("/etc/hostname"); err == nil {
			fail("landlock: /etc/hostname readable")
		}
		if err := os.WriteFile(filepath.Join(roDir, "x"), []byte("x"), 0o600); err == nil {
			fail("landlock: read-only dir writable")
		}
	}
	if rep.Seccomp && action == ActionErrno { // with kill, a forbidden call ends the child
		if _, err := net.DialTimeout("tcp", ln.Addr().String(), time.Second); err == nil {
			fail("seccomp: outbound connection possible")
		}
		if err := exec.Command("/bin/true").Run(); err == nil {
			fail("seccomp: exec possible")
		}
		if _, _, e := syscall.RawSyscall(syscall.SYS_SETUID, 0, 0, 0); e == 0 && os.Getuid() != 0 {
			fail("seccomp: setuid possible")
		}
		if _, _, e := syscall.RawSyscall(syscall.SYS_PTRACE, 0, 0, 0); e != syscall.EPERM {
			fail("seccomp: ptrace returned %v", e)
		}
	}
	if os.Geteuid() == 0 {
		if err := os.WriteFile("/proc/sys/kernel/hostname", []byte("x"), 0); err == nil {
			fail("root could still write a sysctl")
		}
	}
	fmt.Printf("REPORT landlock=%d seccomp=%v caps=%v\n", rep.LandlockABI, rep.Seccomp, rep.CapsDropped)
	for _, f := range fails {
		fmt.Println("FAIL", f)
	}
	fmt.Printf("PORT %d\n", port)

	mux := http.NewServeMux()
	mux.HandleFunc("/write", func(w http.ResponseWriter, r *http.Request) {
		p := filepath.Join(rwDir, "scores.json")
		tmp := p + ".tmp"
		if err := os.WriteFile(tmp, []byte(`{"ok":true}`), 0o600); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		f, _ := os.Open(tmp)
		_ = f.Sync()
		_ = f.Close()
		if err := os.Rename(tmp, p); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		b, err := os.ReadFile(filepath.Join(roDir, "static.txt"))
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		_, _ = w.Write(b)
	})
	_ = http.Serve(ln, mux)
	return 0
}

func runChild(t *testing.T, action string) {
	t.Helper()
	rw, ro := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(ro, "static.txt"), []byte("static ok"), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	cmd.Env = append(os.Environ(), "HARDEN_CHILD="+action, "HARDEN_RW="+rw, "HARDEN_RO="+ro)
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()

	sc := bufio.NewScanner(out)
	port := ""
	for sc.Scan() {
		line := sc.Text()
		t.Log(line)
		switch {
		case strings.HasPrefix(line, "FAIL"), strings.HasPrefix(line, "ERR"):
			t.Error(line)
		case strings.HasPrefix(line, "PORT "):
			port = strings.TrimPrefix(line, "PORT ")
		}
		if port != "" {
			break
		}
	}
	if port == "" {
		_ = cmd.Wait()
		if cmd.ProcessState.ExitCode() == exitCgo {
			t.Skip("test binary built with cgo; run with CGO_ENABLED=0")
		}
		t.Fatalf("child exited early with code %d", cmd.ProcessState.ExitCode())
	}
	client := &http.Client{Timeout: 5 * time.Second}
	for i := 0; i < 3; i++ { // several requests: new connections, new goroutines/threads
		resp, err := client.Get("http://127.0.0.1:" + port + "/write")
		if err != nil {
			t.Fatalf("request to the hardened child failed: %v", err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 200 || string(body) != "static ok" {
			t.Fatalf("hardened child: %d %s", resp.StatusCode, body)
		}
	}
	if b, err := os.ReadFile(filepath.Join(rw, "scores.json")); err != nil || string(b) != `{"ok":true}` {
		t.Fatalf("child did not write its data dir: %v %q", err, b)
	}
}

func TestHardenedChildErrno(t *testing.T) { runChild(t, ActionErrno) }

// With KILL_PROCESS any system call outside the allow list during serving
// would kill the child, so this proves the allow list is complete for
// net/http and file I/O.
func TestHardenedChildKill(t *testing.T) { runChild(t, ActionKill) }

func TestFilterShape(t *testing.T) {
	for _, a := range []string{ActionErrno, ActionKill, ActionTrap, ActionLog} {
		f, err := BuildFilter(a, 1234)
		if err != nil {
			t.Fatal(err)
		}
		if len(f) < 50 || len(f) > maxProgLen {
			t.Fatalf("filter length %d", len(f))
		}
		if f[len(f)-1].Code != bpfRetK {
			t.Fatal("filter must end with a return")
		}
	}
	if _, err := BuildFilter("ignore", 1); err == nil {
		t.Fatal("unknown action accepted")
	}
	seen := map[uintptr]bool{}
	for _, nr := range AllowedSyscalls() {
		if seen[nr] {
			t.Errorf("duplicate syscall %d in allow list", nr)
		}
		seen[nr] = true
	}
}

func TestCheckRoot(t *testing.T) {
	if os.Geteuid() == 0 {
		if CheckRoot(false) == nil {
			t.Fatal("root must be refused")
		}
		if CheckRoot(true) != nil {
			t.Fatal("-allow-root must allow root")
		}
		return
	}
	if CheckRoot(false) != nil {
		t.Fatal("non-root refused")
	}
}
